import type { App } from 'firebase-admin/app'
import type { PayloadHandler, PayloadRequest } from 'payload'

import { getAppCheck } from 'firebase-admin/app-check'
import { headersWithCors } from 'payload'

import '../lib/firebase-admin.js'

/**
 * Default HTTP header carrying a Firebase App Check token.
 */
export const DEFAULT_APP_CHECK_HEADER = 'x-firebase-appcheck'

/**
 * Options for verifying a Firebase App Check token on the server.
 */
export interface AppCheckVerifyOptions {
  /**
   * Allows bypassing App Check verification in non-production environments when the configured
   * debug bypass environment variable equals `'true'`.
   * Never active when `NODE_ENV === 'production'`.
   * Defaults to `false`.
   */
  allowDebugBypass?: boolean
  /**
   * Optional allowlist of Firebase App IDs permitted to access the endpoint.
   */
  allowedAppIds?: string[]
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * Enables Firebase App Check replay protection by marking the token as consumed.
   * Note: Adds an extra backend round-trip to Firebase per verification call.
   * Defaults to `false`.
   */
  consume?: boolean
  /**
   * Environment variable checked when `allowDebugBypass` is `true` in non-production environments.
   * Defaults to `'FIREBASE_APPCHECK_DEBUG_BYPASS'`.
   */
  debugBypassEnvVar?: string
  /**
   * Custom HTTP header name to read the App Check token from.
   * Defaults to {@link DEFAULT_APP_CHECK_HEADER}.
   */
  headerName?: string
}

/**
 * Result of verifying a Firebase App Check token.
 */
export interface AppCheckVerifyResult {
  alreadyConsumed?: boolean
  appId?: string
  bypassed?: boolean
  error?: string
  ok: boolean
  reason?: 'already_consumed' | 'disallowed_app_id' | 'invalid_token' | 'missing_token'
  token?: unknown
}

/**
 * Options for {@link createAppCheckMiddleware}.
 */
export interface AppCheckMiddlewareOptions extends AppCheckVerifyOptions {
  /**
   * Paths excluded from App Check enforcement (checked before `includePaths`).
   */
  excludePaths?: (RegExp | string)[]
  /**
   * When provided, only matching paths are enforced by App Check.
   */
  includePaths?: (RegExp | string)[]
  /**
   * HTTP methods to enforce (case-insensitive). When omitted, all methods are enforced.
   */
  methods?: string[]
}

const isDebugBypassActive = (options?: AppCheckVerifyOptions): boolean => {
  if (options?.allowDebugBypass !== true) {
    return false
  }
  if (process.env.NODE_ENV === 'production') {
    return false
  }
  const envVar = options.debugBypassEnvVar || 'FIREBASE_APPCHECK_DEBUG_BYPASS'
  return process.env[envVar] === 'true'
}

const extractHeader = (
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
  headerName: string,
): null | string => {
  if (!headers) {
    return null
  }
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(headerName)
  }
  const target = headerName.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) {
        return value[0] ?? null
      }
      return value ?? null
    }
  }
  return null
}

const buildErrorHeaders = (req: PayloadRequest): Headers => {
  const headers = new Headers()
  if (req?.payload?.config) {
    return headersWithCors({ headers, req })
  }
  return headers
}

const matchesPathPattern = (pathname: string, pattern: RegExp | string): boolean => {
  if (typeof pattern === 'string') {
    if (pattern.endsWith('/')) {
      return pathname.startsWith(pattern)
    }
    return pathname === pattern || pathname.startsWith(`${pattern}/`)
  }
  const safeRegex = pattern.global
    ? new RegExp(pattern.source, pattern.flags.replace('g', ''))
    : pattern
  return safeRegex.test(pathname)
}

/**
 * Verifies a Firebase App Check token using the Firebase Admin SDK.
 */
export async function verifyAppCheckToken(
  token: null | string | undefined,
  options?: AppCheckVerifyOptions,
): Promise<AppCheckVerifyResult> {
  if (isDebugBypassActive(options)) {
    return { bypassed: true, ok: true }
  }

  const trimmedToken = typeof token === 'string' ? token.trim() : ''
  if (!trimmedToken) {
    return {
      error: 'Missing Firebase App Check token.',
      ok: false,
      reason: 'missing_token',
    }
  }

  try {
    const response = await getAppCheck(options?.app).verifyToken(
      trimmedToken,
      options?.consume ? { consume: true } : undefined,
    )

    if (options?.consume && response.alreadyConsumed) {
      return {
        alreadyConsumed: true,
        appId: response.appId,
        error: 'App Check token has already been consumed.',
        ok: false,
        reason: 'already_consumed',
      }
    }

    if (options?.allowedAppIds?.length && !options.allowedAppIds.includes(response.appId)) {
      return {
        alreadyConsumed: response.alreadyConsumed,
        appId: response.appId,
        error: `App Check token appId "${response.appId}" is not allowed.`,
        ok: false,
        reason: 'disallowed_app_id',
      }
    }

    return {
      alreadyConsumed: response.alreadyConsumed,
      appId: response.appId,
      ok: true,
      token: response.token,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      error: message || 'Invalid Firebase App Check token.',
      ok: false,
      reason: 'invalid_token',
    }
  }
}

/**
 * Wraps a Payload endpoint handler with Firebase App Check token verification.
 * On success, attaches the verification result to `req.context.appCheck`.
 * On failure, returns a `401` JSON response with `{ error, reason }`.
 */
export function withAppCheck(
  handler: PayloadHandler,
  options?: AppCheckVerifyOptions,
): PayloadHandler {
  const headerName = options?.headerName || DEFAULT_APP_CHECK_HEADER

  return async (req: PayloadRequest): Promise<Response> => {
    const token = extractHeader(
      req.headers as Headers | Record<string, string | string[] | undefined> | undefined,
      headerName,
    )
    const result = await verifyAppCheckToken(token, options)

    if (!result.ok) {
      return Response.json(
        { error: result.error, reason: result.reason },
        { headers: buildErrorHeaders(req), status: 401 },
      )
    }

    if (!req.context) {
      ;(req as { context: Record<string, unknown> }).context = {}
    }
    req.context.appCheck = result

    return handler(req)
  }
}

/**
 * Creates a request guard compatible with Next.js Node.js `proxy.ts` or Node.js `middleware.ts`.
 * Requires the Node.js runtime (`firebase-admin/app-check` is not compatible with the Edge runtime).
 * Returns `null` when the request is skipped, bypassed, or carries a valid App Check token;
 * returns a `401` JSON `Response` when verification fails.
 */
export function createAppCheckMiddleware(
  options: AppCheckMiddlewareOptions = {},
): (request: Request) => Promise<null | Response> {
  const {
    excludePaths,
    headerName = DEFAULT_APP_CHECK_HEADER,
    includePaths,
    methods,
    ...verifyOptions
  } = options

  const normalizedMethods = methods?.length
    ? new Set(methods.map((method) => method.toUpperCase()))
    : null

  return async (request: Request): Promise<null | Response> => {
    if (normalizedMethods && !normalizedMethods.has(request.method.toUpperCase())) {
      return null
    }

    const pathname = new URL(request.url, 'http://localhost').pathname

    if (
      excludePaths?.length &&
      excludePaths.some((pattern) => matchesPathPattern(pathname, pattern))
    ) {
      return null
    }

    if (
      includePaths?.length &&
      !includePaths.some((pattern) => matchesPathPattern(pathname, pattern))
    ) {
      return null
    }

    const token = request.headers.get(headerName)
    const result = await verifyAppCheckToken(token, verifyOptions)

    if (!result.ok) {
      return Response.json({ error: result.error, reason: result.reason }, { status: 401 })
    }

    return null
  }
}
