import type {
  AuthStrategyFunction,
  AuthStrategyFunctionArgs,
  AuthStrategyResult,
  PayloadRequest,
} from 'payload'

import { getAuth } from 'firebase-admin/auth'
import { jwtVerify } from 'jose'

import '../lib/firebase-admin.js'
import {
  type DecodedFirebaseToken,
  isUserLocked,
  resolveFirebaseUser,
} from './resolveFirebaseUser.js'

export type AuthStrategy = {
  authenticate: AuthStrategyFunction
  name: string
}

const parseCookies = (cookieHeader: null | string): Record<string, string> => {
  if (!cookieHeader) {
    return {}
  }
  const cookies: Record<string, string> = {}
  cookieHeader.split(';').forEach((cookie) => {
    const [name, ...rest] = cookie.trim().split('=')
    if (name && rest.length > 0) {
      cookies[name] = decodeURIComponent(rest.join('='))
    }
  })
  return cookies
}

const getHeader = (
  headers: Headers | null | Record<string, string | string[] | undefined> | undefined,
  name: string,
): null | string => {
  if (!headers) {
    return null
  }
  if (typeof (headers as Headers).get === 'function') {
    return (
      (headers as Headers).get(name) ||
      (headers as Headers).get(name.toLowerCase()) ||
      (headers as Headers).get(name.toUpperCase()) ||
      null
    )
  }
  if (typeof headers === 'object') {
    const lowerName = name.toLowerCase()
    const headerObj = headers as Record<string, string | string[] | undefined>
    for (const key of Object.keys(headerObj)) {
      if (key.toLowerCase() === lowerName) {
        const val = headerObj[key]
        return Array.isArray(val) ? val.join('; ') : val ? String(val) : null
      }
    }
  }
  return null
}

export type FirebaseStrategyOptions = {
  allowSSOSignup?: boolean
  requireEmailVerified?: boolean
  usersCollectionSlug?: string
}

export const createFirebaseStrategy = (
  options: FirebaseStrategyOptions | string = 'users',
): AuthStrategy => {
  const usersCollectionSlug =
    typeof options === 'string'
      ? options || process.env.FIREBASE_USERS_COLLECTION_SLUG || 'users'
      : (options.usersCollectionSlug ?? (process.env.FIREBASE_USERS_COLLECTION_SLUG || 'users'))

  const allowSSOSignup =
    typeof options === 'string'
      ? process.env.FIREBASE_ALLOW_SSO_SIGNUP === 'true' ||
        process.env.FIREBASE_ALLOW_SSO_SIGNUP === '1'
      : (options.allowSSOSignup ??
        (process.env.FIREBASE_ALLOW_SSO_SIGNUP === 'true' ||
          process.env.FIREBASE_ALLOW_SSO_SIGNUP === '1'))

  const requireEmailVerified =
    typeof options === 'string'
      ? process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== 'false' &&
        process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== '0'
      : (options.requireEmailVerified ??
        (process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== 'false' &&
          process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== '0'))

  return {
    name: 'firebase',
    authenticate: async ({
      headers,
      isGraphQL = false,
      payload,
      req,
    }: { req?: PayloadRequest } & AuthStrategyFunctionArgs): Promise<AuthStrategyResult> => {
      try {
        const authHeader = getHeader(headers, 'authorization')
        let decodedToken: DecodedFirebaseToken | null = null

        // 1. Try Firebase Auth token from Authorization header if present
        if (authHeader && authHeader.startsWith('Bearer ')) {
          const token = authHeader.split(' ')[1]
          if (token) {
            try {
              decodedToken = await getAuth().verifyIdToken(token, true)
            } catch {
              // Token is not a valid Firebase ID token; will fall through to Payload JWT check
            }
          }
        }

        if (decodedToken) {
          const resolved = await resolveFirebaseUser({
            allowSSOSignup,
            decodedToken,
            payload,
            req,
            requireEmailVerified,
            usersCollectionSlug,
          })

          if (resolved.status === 'authenticated') {
            return {
              user: {
                ...resolved.user,
                _strategy: 'firebase',
                collection: usersCollectionSlug,
              },
            }
          }

          return { user: null }
        }

        // 2. Try Payload JWT token from Authorization header or Cookie header
        let payloadToken: null | string = null

        if (authHeader) {
          if (authHeader.startsWith('JWT ')) {
            payloadToken = authHeader.split(' ')[1]
          } else if (authHeader.startsWith('Bearer ')) {
            payloadToken = authHeader.split(' ')[1]
          }
        }

        const cookiePrefix = payload?.config?.cookiePrefix || 'payload'
        const cookieName = `${cookiePrefix}-token`

        if (!payloadToken) {
          const rawCookieHeader = getHeader(headers, 'cookie')
          const cookies = parseCookies(rawCookieHeader)
          payloadToken = cookies[cookieName] || null
        }

        // Fallback: Read from Next.js cookie store if available
        if (!payloadToken) {
          try {
            const { cookies: getNextCookies } = await import('next/headers')
            const cookieStore = await getNextCookies()
            payloadToken = cookieStore.get(cookieName)?.value || null
          } catch {
            // next/headers unavailable in non-Next environments
          }
        }

        if (payloadToken && payloadToken.split('.').length === 3) {
          try {
            const secret = payload?.secret
            if (!secret) {
              return { user: null }
            }
            const secretBytes = new Uint8Array(Buffer.from(secret))
            const { payload: decodedPayload } = await jwtVerify(payloadToken, secretBytes)

            if (decodedPayload?.id) {
              const userCol = (decodedPayload.collection as string) || usersCollectionSlug
              if (userCol !== usersCollectionSlug) {
                return { user: null }
              }
              const collectionConfig = payload.collections?.[userCol]?.config
              const authConfig =
                typeof collectionConfig?.auth === 'object' ? collectionConfig.auth : undefined
              const depth = isGraphQL ? 0 : authConfig?.depth

              const user = await payload.findByID({
                id: decodedPayload.id as string,
                collection: userCol,
                ...(depth !== undefined ? { depth } : {}),
                overrideAccess: true,
                req,
              })
              if (!user) {
                return { user: null }
              }
              if (isUserLocked((user as { lockUntil?: unknown }).lockUntil)) {
                return { user: null }
              }
              if (authConfig?.verify && (user as { _verified?: boolean })._verified === false) {
                return { user: null }
              }

              let sid: string | undefined
              if (authConfig?.useSessions) {
                const tokenSid =
                  typeof decodedPayload.sid === 'string' ? decodedPayload.sid : undefined
                const userSessions = (user as { sessions?: Array<{ id?: string }> }).sessions
                if (Array.isArray(userSessions)) {
                  const existingSession = tokenSid
                    ? userSessions.find((s) => s.id === tokenSid)
                    : undefined
                  if (!existingSession || !tokenSid) {
                    return { user: null }
                  }
                  sid = tokenSid
                }
              }

              return {
                user: {
                  ...user,
                  ...(sid ? { _sid: sid } : {}),
                  _strategy: 'firebase',
                  collection: userCol,
                },
              }
            }
          } catch {
            // Invalid or expired token
          }
        }
      } catch {
        // Authentication error
      }

      return { user: null }
    },
  }
}

export const firebaseStrategy = createFirebaseStrategy('users')
