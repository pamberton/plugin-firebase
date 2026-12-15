import type { JWTVerifyGetKey } from 'jose'
import type { PayloadRequest } from 'payload'

import { createRemoteJWKSet, jwtVerify } from 'jose'
import { timingSafeEqual } from 'node:crypto'

export const GOOGLE_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs'

export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']

export interface CloudSchedulerAccessOptions {
  /**
   * Explicitly opt in to accepting any Google-signed OIDC JWT with `email_verified: true`
   * when neither `audience` nor `allowedServiceAccounts` is configured.
   * Defaults to `false` (fail-closed).
   */
  allowAnyVerifiedGoogleAccount?: boolean
  /**
   * Optional list of allowed Google service account emails (matches the OIDC `email` claim).
   */
  allowedServiceAccounts?: string[]
  /**
   * When true, falls back to checking `CRON_SECRET` (or `fallbackSecretEnvVar`) via timing-safe comparison.
   * @default false
   */
  allowStaticSecretFallback?: boolean
  /**
   * When true, any authenticated Payload user on `req.user` is allowed to run jobs.
   * Defaults to `false` (fail-closed; use `isAdmin` or Google OIDC verification in production).
   * @default false
   */
  allowUser?: boolean
  /**
   * Expected OIDC `aud` claim (for example, your Cloud Run / App Hosting endpoint URL).
   */
  audience?: string
  /**
   * Environment variable name containing a shared Bearer secret fallback.
   * Implies static secret fallback when provided.
   */
  fallbackSecretEnvVar?: string
  /**
   * Optional predicate evaluated when `req.user` is present (e.g. `({ req }) => req.user?.role === 'admin'`).
   */
  isAdmin?: (args: { req: CloudSchedulerAccessRequest }) => boolean
  /**
   * Optional custom JWKS resolver (for example, a local JWK set in unit tests).
   */
  jwks?: JWTVerifyGetKey | ReturnType<typeof createRemoteJWKSet>
  /**
   * Custom JWKS endpoint URL. Defaults to `GOOGLE_JWKS_URI`.
   */
  jwksUri?: string
}

export type CloudSchedulerAccessRequest =
  | {
      headers?: Headers | Record<string, unknown>
      user?: unknown
    }
  | PayloadRequest

function extractAuthorizationHeader(
  headers: Headers | Record<string, unknown> | undefined,
): string | undefined {
  if (!headers) {
    return undefined
  }
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get('authorization') ?? undefined
  }
  const record = headers as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === 'authorization' && typeof value === 'string') {
      return value
    }
  }
  return undefined
}

function timingSafeMatch(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual)
  const expectedBuf = Buffer.from(expected)
  if (actualBuf.byteLength !== expectedBuf.byteLength) {
    return false
  }
  return timingSafeEqual(actualBuf, expectedBuf)
}

/**
 * Creates a Payload `jobs.access.run` handler that verifies Google Cloud Scheduler / Cloud Tasks
 * OIDC Bearer JWTs via Google's public JWKS, with optional authenticated user and static secret fallback.
 */
export function createCloudSchedulerAccessHandler(options: CloudSchedulerAccessOptions = {}) {
  const allowUser = options.allowUser ?? false
  const jwks = options.jwks ?? createRemoteJWKSet(new URL(options.jwksUri ?? GOOGLE_JWKS_URI))
  const fallbackSecretEnvVar =
    options.fallbackSecretEnvVar ?? (options.allowStaticSecretFallback ? 'CRON_SECRET' : undefined)
  const audience = options.audience ?? (process.env.FIREBASE_JOBS_OIDC_AUDIENCE || undefined)
  const envAllowedSAs = process.env.FIREBASE_JOBS_ALLOWED_SERVICE_ACCOUNTS
    ? process.env.FIREBASE_JOBS_ALLOWED_SERVICE_ACCOUNTS.split(',')
        .map((sa) => sa.trim())
        .filter(Boolean)
    : undefined
  const allowedSAs = options.allowedServiceAccounts ?? envAllowedSAs
  const normalizedAllowedSAs = allowedSAs?.length
    ? new Set(allowedSAs.map((sa) => sa.toLowerCase()))
    : null
  const hasOidcConstraint =
    Boolean(audience) ||
    Boolean(normalizedAllowedSAs) ||
    options.allowAnyVerifiedGoogleAccount === true

  return async ({ req }: { req?: CloudSchedulerAccessRequest }): Promise<boolean> => {
    if (req?.user) {
      if (options.isAdmin?.({ req }) === true) {
        return true
      }
      if (allowUser) {
        return true
      }
    }

    const authHeader = extractAuthorizationHeader(req?.headers)
    if (!authHeader) {
      return false
    }

    const trimmed = authHeader.trim()
    if (!trimmed.toLowerCase().startsWith('bearer ')) {
      return false
    }
    const token = trimmed.slice(7).trim()
    if (!token) {
      return false
    }

    if (fallbackSecretEnvVar) {
      const secret = process.env[fallbackSecretEnvVar]
      if (secret && timingSafeMatch(token, secret)) {
        return true
      }
    }

    if (!hasOidcConstraint) {
      return false
    }

    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: GOOGLE_ISSUERS,
        ...(audience ? { audience } : {}),
      })

      if (payload.email_verified !== true) {
        return false
      }

      if (normalizedAllowedSAs) {
        if (
          typeof payload.email !== 'string' ||
          !normalizedAllowedSAs.has(payload.email.toLowerCase())
        ) {
          return false
        }
      }

      return true
    } catch {
      return false
    }
  }
}
