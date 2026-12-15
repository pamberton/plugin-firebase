import type {
  CollectionConfig,
  PayloadHandler,
  PayloadRequest,
  SanitizedCollectionConfig,
} from 'payload'

import { randomUUID } from 'crypto'
import { getAuth } from 'firebase-admin/auth'
import { generatePayloadCookie, getFieldsToSign, headersWithCors, jwtSign } from 'payload'

import '../lib/firebase-admin.js'
import { resolveFirebaseUser } from '../auth/resolveFirebaseUser.js'

export type FirebaseEndpointOptions = {
  allowSSOSignup?: boolean
  requireEmailVerified?: boolean
  usersCollectionSlug?: string
}

const buildResponseHeaders = (req: PayloadRequest, initHeaders?: HeadersInit): Headers => {
  const headers = new Headers(initHeaders)
  if (req?.payload?.config) {
    return headersWithCors({ headers, req })
  }
  return headers
}

export const firebaseLoginEndpoint = (
  options: FirebaseEndpointOptions | string = 'users',
): PayloadHandler => {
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

  return async (req: PayloadRequest): Promise<Response> => {
    try {
      const preParsedData = req.data as { idToken?: string } | undefined
      const body = preParsedData?.idToken
        ? preParsedData
        : (await req.json?.().catch(() => ({}))) || {}
      const authHeader = req.headers?.get ? req.headers.get('authorization') : null
      let idToken = body?.idToken

      if (!idToken && authHeader?.startsWith('Bearer ')) {
        idToken = authHeader.split(' ')[1]
      }

      if (!idToken) {
        return Response.json(
          { error: 'Missing ID token' },
          { headers: buildResponseHeaders(req), status: 400 },
        )
      }

      // Verify the Firebase ID Token using Firebase Admin SDK
      const decodedToken = await getAuth().verifyIdToken(idToken, true)
      const payload = req.payload

      if (!payload?.secret) {
        return Response.json(
          { error: 'Server authentication configuration error: missing Payload secret.' },
          { headers: buildResponseHeaders(req), status: 500 },
        )
      }

      const resolved = await resolveFirebaseUser({
        allowSSOSignup,
        decodedToken,
        payload,
        req,
        requireEmailVerified,
        usersCollectionSlug,
      })

      if (resolved.status === 'denied') {
        let errorMessage = 'User registration via SSO is disabled.'
        if (resolved.reason === 'email_unverified') {
          errorMessage = 'Email address is not verified.'
        } else if (resolved.reason === 'uid_mismatch') {
          errorMessage = 'Account is already linked to a different Firebase identity.'
        } else if (resolved.reason === 'user_locked') {
          errorMessage = 'This user account is currently locked.'
        }
        return Response.json(
          { error: errorMessage },
          { headers: buildResponseHeaders(req), status: 401 },
        )
      }

      let user = resolved.user

      const collectionConfig =
        payload.collections?.[usersCollectionSlug]?.config || payload.collections?.['users']?.config
      const authConfig =
        typeof collectionConfig?.auth === 'object' ? collectionConfig.auth : undefined
      const tokenExpiration = authConfig?.tokenExpiration || 7200

      // Create and persist session if useSessions is enabled on the collection
      let sid: string | undefined
      if (authConfig?.useSessions) {
        sid = randomUUID()
        const now = new Date()
        const expiresAt = new Date(now.getTime() + tokenExpiration * 1000)
        const session = { id: sid, createdAt: now, expiresAt }

        if (payload.db?.findOne && payload.db?.updateOne) {
          const dbUser = await payload.db.findOne({
            collection: usersCollectionSlug,
            req,
            where: { id: { equals: user.id } },
          })
          if (dbUser) {
            const dbUserRecord = dbUser as unknown as {
              sessions?: Array<{ expiresAt?: Date | string; id: string }>
            } & Record<string, unknown>
            const rawSessions = Array.isArray(dbUserRecord.sessions) ? dbUserRecord.sessions : []
            const activeSessions = rawSessions.filter((s) => {
              if (!s?.expiresAt) {
                return false
              }
              const expDate = s.expiresAt instanceof Date ? s.expiresAt : new Date(s.expiresAt)
              return expDate > now
            })
            dbUserRecord.sessions = [...activeSessions, session]
            dbUserRecord.updatedAt = null
            await payload.db.updateOne({
              id: user.id,
              collection: usersCollectionSlug,
              data: dbUserRecord,
              req,
              returning: false,
            })
          }
        }
      }

      if (collectionConfig?.hooks?.beforeLogin?.length) {
        for (const hook of collectionConfig.hooks.beforeLogin) {
          user =
            (await hook({
              collection: collectionConfig,
              context: req.context || {},
              req,
              user,
            })) || user
        }
      }

      const fieldsToSign = collectionConfig?.fields
        ? getFieldsToSign({
            collectionConfig: collectionConfig as CollectionConfig,
            email: String(user.email),
            sid,
            user: user as unknown as PayloadRequest['user'],
          })
        : {
            id: user.id,
            collection: usersCollectionSlug,
            email: String(user.email),
            ...(sid ? { sid } : {}),
          }

      const { exp, token } = await jwtSign({
        fieldsToSign,
        secret: payload.secret,
        tokenExpiration,
      })

      req.user = user as unknown as PayloadRequest['user']

      if (collectionConfig?.hooks?.afterLogin?.length) {
        for (const hook of collectionConfig.hooks.afterLogin) {
          user =
            (await hook({
              collection: collectionConfig,
              context: req.context || {},
              req,
              token,
              user,
            })) || user
        }
      }

      const cookiePrefix = payload.config?.cookiePrefix || 'payload'
      const cookieName = `${cookiePrefix}-token`
      const isProduction = process.env.NODE_ENV === 'production'
      const effectiveAuthConfig = {
        cookies: {
          domain: authConfig?.cookies?.domain,
          sameSite: authConfig?.cookies?.sameSite ?? 'Lax',
          secure: authConfig?.cookies?.secure ?? isProduction,
        },
        tokenExpiration,
      } as SanitizedCollectionConfig['auth']

      const cookieHeader = generatePayloadCookie({
        collectionAuthConfig: effectiveAuthConfig,
        cookiePrefix,
        token,
      })

      // Also set in Next.js cookie store if running in Next.js environment
      try {
        const { cookies: getNextCookies } = await import('next/headers')
        const cookieStore = await getNextCookies()
        const sameSiteOpt =
          typeof effectiveAuthConfig.cookies.sameSite === 'string'
            ? (effectiveAuthConfig.cookies.sameSite.toLowerCase() as 'lax' | 'none' | 'strict')
            : 'lax'
        cookieStore.set(cookieName, token, {
          ...(effectiveAuthConfig.cookies.domain
            ? { domain: effectiveAuthConfig.cookies.domain }
            : {}),
          httpOnly: true,
          maxAge: tokenExpiration,
          path: '/',
          sameSite: sameSiteOpt,
          secure: Boolean(effectiveAuthConfig.cookies.secure),
        })
      } catch {
        // next/headers unavailable in non-Next environments
      }

      return Response.json(
        {
          exp,
          success: true,
          ...(authConfig?.removeTokenFromResponses ? {} : { token }),
          user,
        },
        {
          headers: buildResponseHeaders(req, {
            'Set-Cookie': cookieHeader,
          }),
        },
      )
    } catch (error: unknown) {
      if (req?.payload?.logger?.error) {
        req.payload.logger.error({
          err: error,
          msg: '[@pamberton/plugin-firebase] Authentication failed in firebaseLoginEndpoint',
        })
      }
      return Response.json(
        { error: 'Authentication failed' },
        { headers: buildResponseHeaders(req), status: 401 },
      )
    }
  }
}
