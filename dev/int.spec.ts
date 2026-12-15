import type { Payload, PayloadRequest } from 'payload'

import config from '@payload-config'
import { getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import {
  createCustomClaimsSyncHook,
  createDeviceTokensCollection,
  createFirestoreProjectionHooks,
  createMediaCallbackEndpoint,
  createRemoteConfigGlobalHook,
  createSendPushNotificationTask,
  firebasePlugin,
  withFirebaseJobs,
} from '@pamberton/plugin-firebase'
import { createFirebaseStorageAdapter } from '@pamberton/plugin-firebase/storage'
import { createFirebaseStrategy } from '../src/auth/firebaseStrategy.js'
import { firebaseLoginEndpoint } from '../src/endpoints/firebaseLogin.js'
import { devUser } from './helpers/credentials.js'

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    createUser: vi.fn(
      async (params: { displayName?: string; email: string; firebaseUID?: string }) => ({
        displayName: params.displayName,
        email: params.email,
        uid: params.firebaseUID || `mock-created-uid-${Math.random().toString(36).slice(2, 9)}`,
      }),
    ),
    deleteUser: vi.fn(async () => ({})),
    getUserByEmail: vi.fn(async () => {
      const err = new Error('User not found') as Error & { code: string }
      err.code = 'auth/user-not-found'
      throw err
    }),
    updateUser: vi.fn(async () => ({})),
    verifyIdToken: vi.fn(async (token: string) => {
      if (token === 'valid-test-token') {
        return {
          email: 'testuser@example.com',
          email_verified: true,
          name: 'Test Firebase User',
          uid: 'test-firebase-uid-123',
        }
      }
      if (token === 'sso-new-user-token') {
        return {
          email: 'new-sso-user@example.com',
          email_verified: true,
          name: 'New SSO User',
          uid: 'new-sso-uid-456',
        }
      }
      if (token === 'unverified-email-token') {
        return {
          email: 'testuser@example.com',
          email_verified: false,
          name: 'Spoofed Unverified User',
          uid: 'attacker-uid-999',
        }
      }
      throw new Error('Invalid token')
    }),
  }),
}))

let payload: Payload
const firebaseStrategy = createFirebaseStrategy({
  allowSSOSignup: false,
  usersCollectionSlug: 'users',
})

beforeAll(async () => {
  payload = await getPayload({ config })
})

afterAll(async () => {
  if (payload) {
    await payload.destroy()
  }
})

describe('Firebase Plugin Configuration & Schema', () => {
  test('plugin attaches firebaseUID field to users collection', () => {
    const userCollection = payload.collections['users']
    expect(userCollection).toBeDefined()

    const firebaseUidField = userCollection.config.fields.find(
      (f: { name?: string }) => 'name' in f && f.name === 'firebaseUID',
    )
    expect(firebaseUidField).toBeDefined()
    expect((firebaseUidField as { unique?: boolean }).unique).toBe(true)
    expect(
      (firebaseUidField as { admin?: { position?: string; readOnly?: boolean } }).admin?.position,
    ).toBe('sidebar')
    expect(
      (firebaseUidField as { admin?: { position?: string; readOnly?: boolean } }).admin?.readOnly,
    ).toBe(true)
    const access = (
      firebaseUidField as { access?: { create?: () => boolean; update?: () => boolean } }
    ).access
    expect(access?.create?.()).toBe(false)
    expect(access?.update?.()).toBe(false)
  })

  test('plugin registers firebase auth strategy on users collection', () => {
    const userCollection = payload.collections['users']
    const strategies =
      (userCollection.config.auth as { strategies?: { name?: string; authenticate?: unknown }[] })
        ?.strategies || []
    const firebaseStrat = strategies.find((s) => s.name === 'firebase')
    expect(firebaseStrat).toBeDefined()
    expect(typeof firebaseStrat?.authenticate).toBe('function')
  })

  test('plugin registers beforeLogin SSO component in admin config', () => {
    const beforeLoginComponents = (payload.config.admin?.components?.beforeLogin as string[]) || []
    expect(
      beforeLoginComponents.some((comp: string) =>
        comp.includes('@pamberton/plugin-firebase/client#BeforeLogin'),
      ),
    ).toBe(true)
  })

  test('plugin registers /firebase-login collection endpoint', () => {
    const userCollection = payload.collections['users']
    const endpoints = userCollection.config.endpoints || []
    const loginEndpoint = endpoints.find((e) => e.path === '/firebase-login')
    expect(loginEndpoint).toBeDefined()
    expect(loginEndpoint?.method).toBe('post')
  })

  test('plugin seeds default dev user in users collection', async () => {
    const { docs } = await payload.find({
      collection: 'users',
      overrideAccess: true,
      where: {
        email: {
          equals: devUser.email,
        },
      },
    })

    expect(docs.length).toBeGreaterThan(0)
    expect(docs[0].email).toBe(devUser.email)
  })
})

describe('Firebase Auth Strategy Integration', () => {
  test('returns null user when no authorization header is provided', async () => {
    const headers = new Headers()
    const result = await firebaseStrategy.authenticate({ headers, payload })
    expect(result.user).toBeNull()
  })

  test('returns null user when invalid token is provided', async () => {
    const headers = new Headers({ authorization: 'Bearer invalid-token' })
    const result = await firebaseStrategy.authenticate({ headers, payload })
    expect(result.user).toBeNull()
  })

  test('returns null user when token for non-existent user is provided and allowSSOSignup is false', async () => {
    const headers = new Headers({ authorization: 'Bearer valid-test-token' })
    const result = await firebaseStrategy.authenticate({ headers, payload })
    expect(result.user).toBeNull()
  })

  test('authenticates user when valid token is provided and user exists in Payload', async () => {
    await payload
      .delete({
        collection: 'users',
        overrideAccess: true,
        where: { email: { equals: 'testuser@example.com' } },
      })
      .catch(() => {})

    await payload.create({
      collection: 'users',
      context: { skipFirebaseSync: true },
      data: {
        email: 'testuser@example.com',
        name: 'Test Firebase User',
        password: 'password123',
      },
      overrideAccess: true,
    })

    const headers = new Headers({ authorization: 'Bearer valid-test-token' })
    const result = await firebaseStrategy.authenticate({ headers, payload })

    expect(result.user).toBeDefined()
    expect(result.user).not.toBeNull()
    expect(result.user?.email).toBe('testuser@example.com')
    expect((result.user as { firebaseUID?: string })?.firebaseUID).toBe('test-firebase-uid-123')
    expect((result.user as { collection?: string })?.collection).toBe('users')
    expect((result.user as { _strategy?: string })?._strategy).toBe('firebase')
  })

  test('generates a firebaseUID when a user is created in Payload without one', async () => {
    const testEmail = `payloadadmin-${Date.now()}@example.com`
    const newUser = await payload.create({
      collection: 'users',
      data: {
        email: testEmail,
        name: 'Payload Admin',
        password: 'password123',
      },
      overrideAccess: true,
    })

    expect(newUser).toBeDefined()
    expect(newUser.email).toBe(testEmail)
    expect((newUser as { firebaseUID?: string }).firebaseUID).toContain('mock-created-uid')
  })
})

describe('Firebase Login API Route Handler', () => {
  test('returns 400 when missing ID token', async () => {
    const handler = firebaseLoginEndpoint({ allowSSOSignup: false, usersCollectionSlug: 'users' })
    const req = {
      headers: new Headers(),
      json: async () => ({}),
      payload,
    } as unknown as PayloadRequest

    const res = await handler(req)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toBe('Missing ID token')
  })

  test('rejects login with 401 for non-existing user when allowSSOSignup is false', async () => {
    const handler = firebaseLoginEndpoint({ allowSSOSignup: false, usersCollectionSlug: 'users' })
    const req = {
      headers: new Headers(),
      json: async () => ({ idToken: 'valid-test-token-unknown' }),
      payload,
    } as unknown as PayloadRequest

    const res = await handler(req)
    expect(res.status).toBe(401)
  })

  test('provisions user and creates session cookie when allowSSOSignup is true', async () => {
    const handler = firebaseLoginEndpoint({ allowSSOSignup: true, usersCollectionSlug: 'users' })
    const req = {
      headers: new Headers(),
      json: async () => ({ idToken: 'sso-new-user-token' }),
      payload,
    } as unknown as PayloadRequest

    const res = await handler(req)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.success).toBe(true)
    expect(json.token).toBeDefined()
    expect(json.user.email).toBe('new-sso-user@example.com')
    expect(json.user.firebaseUID).toBe('new-sso-uid-456')

    // Verify session token works with firebaseStrategy JWT parsing
    const cookieHeaders = new Headers({
      cookie: `payload-token=${json.token}`,
    })
    const authResult = await firebaseStrategy.authenticate({ headers: cookieHeaders, payload })
    expect(authResult.user).toBeDefined()
    expect(authResult.user?.email).toBe('new-sso-user@example.com')
  })

  test('authenticates existing user and returns token and cookie', async () => {
    const handler = firebaseLoginEndpoint({ allowSSOSignup: false, usersCollectionSlug: 'users' })
    const req = {
      headers: new Headers(),
      json: async () => ({ idToken: 'valid-test-token' }),
      payload,
    } as unknown as PayloadRequest

    const res = await handler(req)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.success).toBe(true)
    expect(json.token).toBeDefined()
    expect(json.user.email).toBe('testuser@example.com')

    const cookieHeaders = new Headers({
      cookie: `payload-token=${json.token}`,
    })
    const authResult = await firebaseStrategy.authenticate({ headers: cookieHeaders, payload })
    expect(authResult.user).toBeDefined()
    expect(authResult.user?.email).toBe('testuser@example.com')
  })

  test('rejects login with 401 when email_verified is false for an existing user email', async () => {
    const handler = firebaseLoginEndpoint({ allowSSOSignup: true, usersCollectionSlug: 'users' })
    const req = {
      headers: new Headers(),
      json: async () => ({ idToken: 'unverified-email-token' }),
      payload,
    } as unknown as PayloadRequest

    const res = await handler(req)
    expect(res.status).toBe(401)
    const json = await res.json()
    expect(json.error).toBe('Email address is not verified.')

    const strategyHeaders = new Headers({ authorization: 'Bearer unverified-email-token' })
    const strategyResult = await firebaseStrategy.authenticate({
      headers: strategyHeaders,
      payload,
    })
    expect(strategyResult.user).toBeNull()
  })
})

describe('Full Feature Suite Integration', () => {
  test('composes extended plugin options against Payload collections, globals, jobs, and endpoints', async () => {
    const plugin = firebasePlugin({
      appCheck: { enabled: true },
      customClaims: { claimFields: ['role'] },
      deviceTokens: true,
      firestoreProjections: { posts: { publishedOnly: true } },
      mediaCallback: { secret: 'integration-secret' },
      remoteConfigGlobals: { site: { prefix: 'site_' } },
    })

    const composed = await plugin({
      collections: [
        { slug: 'users', fields: [{ name: 'role', type: 'text' }] },
        { slug: 'posts', fields: [{ name: 'title', type: 'text' }] },
      ],
      globals: [{ slug: 'site', fields: [{ name: 'banner', type: 'text' }] }],
    } as never)

    expect(composed.collections?.some((c) => c.slug === 'device-tokens')).toBe(true)
    expect(composed.jobs?.tasks?.some((t) => t.slug === 'firebase-send-push')).toBe(true)
    expect(composed.endpoints?.some((e) => e.path === '/firebase/media-callback')).toBe(true)
    expect(composed.globals?.[0]?.hooks?.afterChange?.length).toBe(1)

    const userEndpoints = composed.collections?.[0]?.endpoints
    const loginEp = Array.isArray(userEndpoints)
      ? userEndpoints.find((e) => e.path === '/firebase-login')
      : undefined
    const denied = await loginEp!.handler({
      headers: new Headers(),
      payload,
    } as unknown as PayloadRequest)
    expect(denied.status).toBe(401)
  })

  test('exports storage, jobs, custom claims, firestore, remote-config, messaging, and functions helpers', () => {
    expect(typeof createFirebaseStorageAdapter).toBe('function')
    expect(typeof createCustomClaimsSyncHook).toBe('function')
    expect(typeof createDeviceTokensCollection).toBe('function')
    expect(typeof createSendPushNotificationTask).toBe('function')
    expect(typeof createFirestoreProjectionHooks).toBe('function')
    expect(typeof createRemoteConfigGlobalHook).toBe('function')
    expect(typeof createMediaCallbackEndpoint).toBe('function')
    expect(typeof withFirebaseJobs).toBe('function')
  })
})
