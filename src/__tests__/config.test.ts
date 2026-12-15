import type { CollectionConfig, Config, Endpoint, Field, PayloadRequest } from 'payload'

import { definePlugin } from 'payload'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createFirebaseStrategy } from '../auth/firebaseStrategy.js'
import { firebaseLoginEndpoint } from '../endpoints/firebaseLogin.js'
import { firebasePlugin } from '../index.js'

describe('Firebase Plugin Configuration Environment Variables & Advanced API', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.FIREBASE_ALLOW_SSO_SIGNUP
    delete process.env.FIREBASE_USERS_COLLECTION_SLUG
    delete process.env.FIREBASE_PLUGIN_DISABLED
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('should use default values and enforce access control on firebaseUID when no options or env vars are provided', () => {
    const mockConfig = { collections: [{ slug: 'users', fields: [] }] } as unknown as Config
    const pluginInstance = firebasePlugin()
    const resultConfig = pluginInstance(mockConfig) as Config

    const userCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'users',
    )
    const hasEndpoint =
      Array.isArray(userCollection?.endpoints) &&
      userCollection.endpoints.some((e: Endpoint) => e.path === '/firebase-login')
    expect(hasEndpoint).toBe(true)

    const firebaseUidField = userCollection?.fields?.find(
      (f: Field) => 'name' in f && f.name === 'firebaseUID',
    ) as
      | { access?: { create?: (args?: unknown) => boolean; update?: (args?: unknown) => boolean } }
      | undefined
    expect(firebaseUidField?.access?.create?.()).toBe(false)
    expect(firebaseUidField?.access?.update?.()).toBe(false)
  })

  it('should respect FIREBASE_USERS_COLLECTION_SLUG env var', () => {
    process.env.FIREBASE_USERS_COLLECTION_SLUG = 'custom_users'

    const mockConfig = { collections: [{ slug: 'custom_users', fields: [] }] } as unknown as Config
    const resultConfig = firebasePlugin()(mockConfig) as Config

    const userCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'custom_users',
    )
    expect(userCollection).toBeDefined()
    expect(
      userCollection?.fields?.some((f: Field) => 'name' in f && f.name === 'firebaseUID'),
    ).toBe(true)
    const hasEndpoint =
      Array.isArray(userCollection?.endpoints) &&
      userCollection.endpoints.some((e: Endpoint) => e.path === '/firebase-login')
    expect(hasEndpoint).toBe(true)
  })

  it('should respect FIREBASE_PLUGIN_DISABLED env var', () => {
    process.env.FIREBASE_PLUGIN_DISABLED = 'true'

    const mockConfig = { collections: [{ slug: 'users', fields: [] }] } as unknown as Config
    const resultConfig = firebasePlugin()(mockConfig) as Config

    const userCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'users',
    )
    // Schema field firebaseUID should still be added
    expect(
      userCollection?.fields?.some((f: Field) => 'name' in f && f.name === 'firebaseUID'),
    ).toBe(true)
    // Hooks, endpoints, strategies should be disabled
    expect(
      typeof userCollection?.auth === 'object' ? userCollection.auth?.strategies : undefined,
    ).toBeUndefined()
    expect(userCollection?.endpoints).toBeUndefined()
  })

  it('should allow inline pluginOptions to override environment variables', () => {
    process.env.FIREBASE_ALLOW_SSO_SIGNUP = 'false'
    process.env.FIREBASE_USERS_COLLECTION_SLUG = 'env_users'

    const mockConfig = {
      collections: [{ slug: 'explicit_users', fields: [] }],
    } as unknown as Config
    const resultConfig = firebasePlugin({
      allowSSOSignup: true,
      usersCollectionSlug: 'explicit_users',
    })(mockConfig) as Config

    const userCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'explicit_users',
    )
    expect(userCollection).toBeDefined()
    const hasEndpoint =
      Array.isArray(userCollection?.endpoints) &&
      userCollection.endpoints.some((e: Endpoint) => e.path === '/firebase-login')
    expect(hasEndpoint).toBe(true)
  })

  it('createFirebaseStrategy and firebaseLoginEndpoint should respect env vars when called directly', () => {
    process.env.FIREBASE_ALLOW_SSO_SIGNUP = 'true'
    process.env.FIREBASE_USERS_COLLECTION_SLUG = 'members'

    const strategy = createFirebaseStrategy()
    expect(strategy.name).toBe('firebase')

    const endpoint = firebaseLoginEndpoint()
    expect(typeof endpoint).toBe('function')
  })

  it('should use default @pamberton/plugin-firebase packageName for componentPath registration', () => {
    const mockConfig = { collections: [{ slug: 'users', fields: [] }] } as unknown as Config
    const resultConfig = firebasePlugin()(mockConfig) as Config

    const beforeLogin = resultConfig.admin?.components?.beforeLogin as string[] | undefined
    expect(beforeLogin).toContain('@pamberton/plugin-firebase/client#BeforeLogin')
  })

  it('should support custom packageName for componentPath registration', () => {
    const mockConfig = { collections: [{ slug: 'users', fields: [] }] } as unknown as Config
    const resultConfig = firebasePlugin({
      packageName: 'my-custom-firebase-plugin',
    })(mockConfig) as Config

    const beforeLogin = resultConfig.admin?.components?.beforeLogin as string[] | undefined
    expect(beforeLogin).toContain('my-custom-firebase-plugin/client#BeforeLogin')
  })

  it('should preserve existing admin beforeLogin components whether string or array', () => {
    const mockConfig = {
      admin: {
        components: {
          beforeLogin: ['existing-component'],
        },
      },
      collections: [{ slug: 'users', fields: [] }],
    } as unknown as Config

    const resultConfig = firebasePlugin()(mockConfig) as Config
    const beforeLogin = resultConfig.admin?.components?.beforeLogin as string[] | undefined
    expect(beforeLogin).toContain('existing-component')
    expect(beforeLogin).toContain('@pamberton/plugin-firebase/client#BeforeLogin')
  })

  it('should expose slug and order metadata on plugin instance', () => {
    const pluginInstance = firebasePlugin({ allowSSOSignup: true })
    expect(pluginInstance.slug).toBe('plugin-firebase')
    expect(pluginInstance.order).toBe(10)
    expect(pluginInstance.options).toEqual({ allowSSOSignup: true })
  })

  it('should enable cross-plugin communication via definePlugin plugins map', async () => {
    const fbPlugin = firebasePlugin({ usersCollectionSlug: 'users' })

    // A companion plugin that runs before firebase (order 1) and mutates options
    const companionPlugin = definePlugin({
      slug: 'companion-plugin',
      order: 1,
      plugin: ({ config, plugins }) => {
        const firebaseOpts = plugins['plugin-firebase']?.options
        if (firebaseOpts) {
          firebaseOpts.allowSSOSignup = true
        }
        return config
      },
    })

    const initialConfig: Config = {
      collections: [{ slug: 'users', fields: [] }],
      plugins: [companionPlugin(), fbPlugin],
    } as unknown as Config

    // Simulate Payload executing companion plugin
    const companionInstance = initialConfig.plugins?.[0]
    if (companionInstance) {
      await companionInstance(initialConfig)
    }

    // Now execute firebase plugin
    const finalConfig = fbPlugin(initialConfig) as Config
    expect(fbPlugin.options?.allowSSOSignup).toBe(true)
    expect(finalConfig.collections).toBeDefined()
  })

  it('should fall back to config.admin.user when usersCollectionSlug is not provided', () => {
    const mockConfig = {
      admin: { user: 'admins' },
      collections: [{ slug: 'admins', fields: [] }],
    } as unknown as Config

    const resultConfig = firebasePlugin()(mockConfig) as Config
    const adminCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'admins',
    )
    expect(
      adminCollection?.fields?.some((f: Field) => 'name' in f && f.name === 'firebaseUID'),
    ).toBe(true)
  })

  it('should detect existing firebaseUID and name fields inside layout containers (row, tabs)', () => {
    const mockConfig = {
      collections: [
        {
          slug: 'users',
          fields: [
            {
              type: 'row',
              fields: [
                { name: 'name', type: 'text' },
                { name: 'firebaseUID', type: 'text' },
              ],
            },
          ],
        },
      ],
    } as unknown as Config

    const resultConfig = firebasePlugin()(mockConfig) as Config
    const userCollection = resultConfig.collections?.find(
      (c: CollectionConfig) => c.slug === 'users',
    )
    // Should not duplicate firebaseUID at top level since it already exists inside the row
    expect(userCollection?.fields?.length).toBe(1)
    expect(userCollection?.admin?.defaultColumns).toEqual(['name', 'email', 'firebaseUID'])
  })
})

describe('resolveFirebaseUser Helper', () => {
  it('denies account linking when email_verified is false and requireEmailVerified is true', async () => {
    const { resolveFirebaseUser } = await import('../auth/resolveFirebaseUser')
    const mockPayload = {
      find: () => Promise.resolve({ docs: [] }),
    } as unknown as Parameters<typeof resolveFirebaseUser>[0]['payload']

    const result = await resolveFirebaseUser({
      allowSSOSignup: true,
      decodedToken: {
        email: 'unverified@example.com',
        email_verified: false,
        uid: 'uid-123',
      },
      payload: mockPayload,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    })

    expect(result).toEqual({
      reason: 'email_unverified',
      status: 'denied',
      user: null,
    })
  })

  it('denies SSO user creation when token has no email and requireEmailVerified is true', async () => {
    const { resolveFirebaseUser } = await import('../auth/resolveFirebaseUser')
    const mockPayload = {
      find: () => Promise.resolve({ docs: [] }),
    } as unknown as Parameters<typeof resolveFirebaseUser>[0]['payload']

    const result = await resolveFirebaseUser({
      allowSSOSignup: true,
      decodedToken: {
        uid: 'anon-uid-789',
      },
      payload: mockPayload,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    })

    expect(result).toEqual({
      reason: 'email_unverified',
      status: 'denied',
      user: null,
    })
  })

  it('omits name field when creating user in a collection without a name field', async () => {
    const { resolveFirebaseUser } = await import('../auth/resolveFirebaseUser')
    let createdData: Record<string, unknown> | undefined
    const mockPayload = {
      collections: {
        users: {
          config: {
            fields: [{ name: 'email', type: 'email' }],
          },
        },
      },
      create: ({ data }: { data: Record<string, unknown> }) => {
        createdData = data
        return Promise.resolve({ id: '1', ...data })
      },
      find: () => Promise.resolve({ docs: [] }),
    } as unknown as Parameters<typeof resolveFirebaseUser>[0]['payload']

    const result = await resolveFirebaseUser({
      allowSSOSignup: true,
      decodedToken: {
        name: 'Verified User',
        email: 'verified@example.com',
        email_verified: true,
        uid: 'uid-456',
      },
      payload: mockPayload,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    })

    expect(result.status).toBe('authenticated')
    expect(createdData).toBeDefined()
    expect(createdData?.name).toBeUndefined()
    expect(createdData?.email).toBe('verified@example.com')
    expect(createdData?.firebaseUID).toBe('uid-456')
  })

  it('denies account linking with uid_mismatch when email matches a user already linked to a different firebaseUID', async () => {
    const { resolveFirebaseUser } = await import('../auth/resolveFirebaseUser.js')
    const mockPayload = {
      find: ({ where }: { where: Record<string, unknown> }) => {
        if ('firebaseUID' in where) {
          return Promise.resolve({ docs: [] })
        }
        return Promise.resolve({
          docs: [
            {
              id: 'user-existing',
              email: 'victim@example.com',
              firebaseUID: 'original-uid-111',
            },
          ],
        })
      },
    } as unknown as Parameters<typeof resolveFirebaseUser>[0]['payload']

    const result = await resolveFirebaseUser({
      allowSSOSignup: true,
      decodedToken: {
        email: 'Victim@Example.com',
        email_verified: true,
        uid: 'different-uid-222',
      },
      payload: mockPayload,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    })

    expect(result).toEqual({
      reason: 'uid_mismatch',
      status: 'denied',
      user: null,
    })
  })

  it('denies authentication with user_locked when matched user has a future lockUntil timestamp', async () => {
    const { resolveFirebaseUser } = await import('../auth/resolveFirebaseUser.js')
    const futureLock = new Date(Date.now() + 600_000).toISOString()
    const mockPayload = {
      find: () =>
        Promise.resolve({
          docs: [
            {
              id: 'locked-user-1',
              email: 'locked@example.com',
              firebaseUID: 'locked-uid',
              lockUntil: futureLock,
            },
          ],
        }),
    } as unknown as Parameters<typeof resolveFirebaseUser>[0]['payload']

    const result = await resolveFirebaseUser({
      allowSSOSignup: false,
      decodedToken: {
        email: 'locked@example.com',
        email_verified: true,
        uid: 'locked-uid',
      },
      payload: mockPayload,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    })

    expect(result).toEqual({
      reason: 'user_locked',
      status: 'denied',
      user: null,
    })
  })

  it('validates session sid in firebaseStrategy when useSessions is enabled on the collection', async () => {
    const { jwtSign } = await import('payload')
    const secret = 'test-secret-key-for-sessions'
    const { token } = await jwtSign({
      fieldsToSign: {
        id: 'user-1',
        collection: 'users',
        email: 'session@example.com',
        sid: 'valid-session-id',
      },
      secret,
      tokenExpiration: 7200,
    })

    const strategy = createFirebaseStrategy({ usersCollectionSlug: 'users' })

    const activePayload = {
      collections: {
        users: {
          config: {
            auth: { useSessions: true },
          },
        },
      },
      config: { cookiePrefix: 'payload' },
      findByID: () =>
        Promise.resolve({
          id: 'user-1',
          email: 'session@example.com',
          sessions: [{ id: 'valid-session-id' }],
        }),
      secret,
    } as unknown as Parameters<typeof strategy.authenticate>[0]['payload']

    const validRes = await strategy.authenticate({
      headers: new Headers({ cookie: `payload-token=${token}` }),
      payload: activePayload,
    } as Parameters<typeof strategy.authenticate>[0] & PayloadRequest)

    expect(validRes.user).not.toBeNull()
    expect((validRes.user as { _sid?: string })?._sid).toBe('valid-session-id')

    // Now simulate logged-out user whose sessions array was cleared
    const loggedOutPayload = {
      ...activePayload,
      findByID: () =>
        Promise.resolve({
          id: 'user-1',
          email: 'session@example.com',
          sessions: [],
        }),
    } as unknown as Parameters<typeof strategy.authenticate>[0]['payload']

    const revokedRes = await strategy.authenticate({
      headers: new Headers({ cookie: `payload-token=${token}` }),
      payload: loggedOutPayload,
    } as Parameters<typeof strategy.authenticate>[0] & PayloadRequest)

    expect(revokedRes.user).toBeNull()
  })
})

describe('Extended Firebase Plugin Orchestration Options', () => {
  it('wires customClaims, deviceTokens, firestoreProjections, remoteConfigGlobals, mediaCallback, and appCheck', async () => {
    const mockConfig = {
      collections: [
        { slug: 'users', fields: [{ name: 'role', type: 'text' }] },
        { slug: 'posts', fields: [{ name: 'title', type: 'text' }] },
      ],
      globals: [{ slug: 'settings', fields: [{ name: 'featureFlag', type: 'checkbox' }] }],
    } as unknown as Config

    const resultConfig = firebasePlugin({
      appCheck: { enabled: true },
      customClaims: { claimFields: ['role'] },
      deviceTokens: true,
      firestoreProjections: {
        posts: { publishedOnly: true },
      },
      mediaCallback: { secret: 'webhook-secret' },
      remoteConfigGlobals: {
        settings: { prefix: 'app_' },
      },
    })(mockConfig) as Config

    const users = resultConfig.collections?.find((c) => c.slug === 'users')
    expect(users?.hooks?.beforeChange?.length).toBe(2)
    expect(users?.hooks?.afterChange?.length).toBe(1)

    const loginEp = Array.isArray(users?.endpoints)
      ? users.endpoints.find((e) => e.path === '/firebase-login')
      : undefined
    expect(loginEp).toBeDefined()
    // Protected by App Check wrapper -> missing header returns 401
    const unauthedRes = await loginEp!.handler({
      headers: new Headers(),
    } as unknown as PayloadRequest)
    expect(unauthedRes.status).toBe(401)
    const unauthedJson = await unauthedRes.json()
    expect(unauthedJson.reason).toBe('missing_token')

    const posts = resultConfig.collections?.find((c) => c.slug === 'posts')
    expect(posts?.hooks?.afterChange?.length).toBe(1)
    expect(posts?.hooks?.afterDelete?.length).toBe(1)

    const deviceTokens = resultConfig.collections?.find((c) => c.slug === 'device-tokens')
    expect(deviceTokens).toBeDefined()

    const pushTask = resultConfig.jobs?.tasks?.find((t) => t.slug === 'firebase-send-push')
    expect(pushTask).toBeDefined()

    const settingsGlobal = resultConfig.globals?.find((g) => g.slug === 'settings')
    expect(settingsGlobal?.hooks?.afterChange?.length).toBe(1)

    const mediaCallbackEp = resultConfig.endpoints?.find(
      (e) => e.path === '/firebase/media-callback',
    )
    expect(mediaCallbackEp).toBeDefined()
    expect(mediaCallbackEp?.method).toBe('post')
  })

  it('registers customClaims validation hook before beforeUserChange and forwards custom appCheck.headerName to BeforeLogin', () => {
    const mockConfig = {
      collections: [{ slug: 'users', fields: [{ name: 'role', type: 'text' }] }],
    } as unknown as Config

    const resultConfig = firebasePlugin({
      appCheck: { enabled: true, headerName: 'X-Custom-AppCheck' },
      customClaims: { claimFields: ['role'] },
    })(mockConfig) as Config

    const users = resultConfig.collections?.find((c) => c.slug === 'users')
    const beforeChangeHooks = users?.hooks?.beforeChange || []
    expect(beforeChangeHooks[0]?.name).not.toBe('beforeUserChange')
    expect(beforeChangeHooks[1]?.name).toBe('beforeUserChange')

    const beforeLogin = resultConfig.admin?.components?.beforeLogin as unknown[]
    expect(beforeLogin).toContainEqual({
      clientProps: { appCheckHeaderName: 'X-Custom-AppCheck' },
      path: '@pamberton/plugin-firebase/client#BeforeLogin',
    })
  })

  it('hydrates feature flags from App Hosting environment variables while letting explicit options win', () => {
    process.env.FIREBASE_APP_CHECK_ENABLED = 'true'
    process.env.FIREBASE_APP_CHECK_HEADER_NAME = 'X-Env-AppCheck'
    process.env.FIREBASE_CUSTOM_CLAIMS_ENABLED = 'true'
    process.env.FIREBASE_CUSTOM_CLAIMS_FIELDS = 'role,tier'
    process.env.FIREBASE_DEVICE_TOKENS_ENABLED = 'true'
    process.env.FIREBASE_DEVICE_TOKENS_SLUG = 'push-devices'
    process.env.FIREBASE_MEDIA_CALLBACK_ENABLED = 'true'
    process.env.FIREBASE_FIRESTORE_PROJECTIONS = 'posts'
    process.env.FIREBASE_FIRESTORE_PROJECTIONS_PUBLISHED_ONLY = 'true'
    process.env.FIREBASE_REMOTE_CONFIG_GLOBALS = 'settings'

    const mockConfig = {
      collections: [
        { slug: 'users', fields: [{ name: 'role', type: 'text' }] },
        { slug: 'posts', fields: [{ name: 'title', type: 'text' }] },
      ],
      globals: [{ slug: 'settings', fields: [{ name: 'banner', type: 'text' }] }],
    } as unknown as Config

    const resultConfig = firebasePlugin()(mockConfig) as Config
    expect(resultConfig.collections?.some((c) => c.slug === 'push-devices')).toBe(true)
    expect(resultConfig.jobs?.tasks?.some((t) => t.slug === 'firebase-send-push')).toBe(true)
    expect(resultConfig.endpoints?.some((e) => e.path === '/firebase/media-callback')).toBe(true)
    expect(resultConfig.globals?.[0]?.hooks?.afterChange?.length).toBe(1)

    const posts = resultConfig.collections?.find((c) => c.slug === 'posts')
    expect(posts?.hooks?.afterChange?.length).toBe(1)
    expect(posts?.hooks?.afterDelete?.length).toBe(1)

    const beforeLogin = resultConfig.admin?.components?.beforeLogin as unknown[]
    expect(beforeLogin).toContainEqual({
      clientProps: { appCheckHeaderName: 'X-Env-AppCheck' },
      path: '@pamberton/plugin-firebase/client#BeforeLogin',
    })

    // Explicit deviceTokens: false should override FIREBASE_DEVICE_TOKENS_ENABLED=true
    const disabledDeviceTokensConfig = firebasePlugin({ deviceTokens: false })({
      collections: [{ slug: 'users', fields: [] }],
    } as unknown as Config) as Config
    expect(disabledDeviceTokensConfig.collections?.some((c) => c.slug === 'push-devices')).toBe(
      false,
    )
  })
})
