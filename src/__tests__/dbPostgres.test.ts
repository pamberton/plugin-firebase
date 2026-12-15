import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  assertFirestoreCompatibleQuery,
  findUnsupportedFirestoreOperators,
  UNSUPPORTED_FIRESTORE_MONGO_OPERATORS,
} from '../db/firestoreGuard.js'
import {
  getPostgresConnectionConfig,
  withFirebasePostgresDb,
} from '../db/withFirebasePostgresDb.js'

describe('Cloud SQL PostgreSQL Database Utilities', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.CLOUD_SQL_CONNECTION_NAME
    delete process.env.DATABASE_URL
    delete process.env.DATABASE_URL_OIDC
    delete process.env.DATABASE_URI
    delete process.env.DATABASE_URI_OIDC
    delete process.env.DATABASE_URL_BUILD
    vi.stubEnv('NODE_ENV', 'test')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    process.env = { ...originalEnv }
  })

  describe('getPostgresConnectionConfig', () => {
    it('returns PostgreSQL default URL and serverless-safe pool defaults', () => {
      const config = getPostgresConnectionConfig()

      expect(config).toEqual({
        connectionString: 'postgresql://127.0.0.1:5432/payload',
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
        max: 5,
      })
    })

    it('uses custom defaultUrl and env precedence cleanly', () => {
      expect(
        getPostgresConnectionConfig({ defaultUrl: 'postgresql://127.0.0.1:5433/custom' })
          .connectionString,
      ).toBe('postgresql://127.0.0.1:5433/custom')

      process.env.DATABASE_URL = 'postgresql://build:pass@10.0.0.2:5432/app'
      expect(getPostgresConnectionConfig().connectionString).toBe(
        'postgresql://build:pass@10.0.0.2:5432/app',
      )

      process.env.DATABASE_URL_OIDC = 'postgresql://iam@10.0.0.2:5432/app'
      expect(getPostgresConnectionConfig().connectionString).toBe(
        'postgresql://iam@10.0.0.2:5432/app',
      )

      expect(
        getPostgresConnectionConfig({ url: 'postgresql://override:pass@db:5432/override' })
          .connectionString,
      ).toBe('postgresql://override:pass@db:5432/override')
    })

    it('resolves Cloud SQL Unix socket host from CLOUD_SQL_CONNECTION_NAME or option', () => {
      process.env.CLOUD_SQL_CONNECTION_NAME = 'my-proj:us-central1:my-pg'

      const fromEnv = getPostgresConnectionConfig()
      expect(fromEnv.host).toBe('/cloudsql/my-proj:us-central1:my-pg')

      const fromOption = getPostgresConnectionConfig({
        cloudSqlConnectionName: 'other-proj:europe-west1:pg-2',
      })
      expect(fromOption.host).toBe('/cloudsql/other-proj:europe-west1:pg-2')
    })

    it('respects explicit TCP host overrides and merges custom pool options', () => {
      process.env.CLOUD_SQL_CONNECTION_NAME = 'my-proj:us-central1:my-pg'

      const explicitPoolHost = getPostgresConnectionConfig({
        pool: {
          host: '10.20.30.40',
          max: 12,
          ssl: { rejectUnauthorized: false },
        },
      })
      expect(explicitPoolHost.host).toBe('10.20.30.40')
      expect(explicitPoolHost.connectionString).toBeUndefined()
      expect(explicitPoolHost.database).toBe('payload')
      expect(explicitPoolHost.max).toBe(12)
      expect(explicitPoolHost.idleTimeoutMillis).toBe(30_000)
      expect(explicitPoolHost.ssl).toEqual({ rejectUnauthorized: false })

      const explicitRemoteUrl = getPostgresConnectionConfig({
        url: 'postgresql://user:pass@postgres.internal:5432/app',
      })
      expect(explicitRemoteUrl.host).toBeUndefined()
      expect(explicitRemoteUrl.connectionString).toBe(
        'postgresql://user:pass@postgres.internal:5432/app',
      )
    })

    it('omits connectionString and extracts user/password/database when Cloud SQL socket host is active', () => {
      const config = getPostgresConnectionConfig({
        cloudSqlConnectionName: 'my-proj:us-central1:pg-1',
        url: 'postgresql://appuser:s%40cret@127.0.0.1:5432/appdb',
      })

      expect(config).toEqual({
        connectionTimeoutMillis: 10_000,
        database: 'appdb',
        host: '/cloudsql/my-proj:us-central1:pg-1',
        idleTimeoutMillis: 30_000,
        max: 5,
        password: 's@cret',
        port: 5432,
        user: 'appuser',
      })
      expect(config.connectionString).toBeUndefined()
    })

    it('parses empty-host Cloud SQL socket URLs, preserves sslmode, and avoids clobbering remote env DATABASE_URL', () => {
      const socketUrlConfig = getPostgresConnectionConfig({
        url: 'postgresql://appuser:s%40cret@/appdb?host=/cloudsql/proj:asia-southeast1:pg&sslmode=disable',
      })
      expect(socketUrlConfig).toMatchObject({
        database: 'appdb',
        host: '/cloudsql/proj:asia-southeast1:pg',
        password: 's@cret',
        ssl: false,
        user: 'appuser',
      })
      expect(socketUrlConfig.connectionString).toBeUndefined()

      // Ambient CLOUD_SQL_CONNECTION_NAME does not override an explicit remote TCP DATABASE_URL
      process.env.CLOUD_SQL_CONNECTION_NAME = 'proj:us-central1:socket-db'
      process.env.DATABASE_URL = 'postgresql://user:pass@pg.internal.example:5432/app'
      const envRemoteConfig = getPostgresConnectionConfig()
      expect(envRemoteConfig.host).toBeUndefined()
      expect(envRemoteConfig.connectionString).toBe(
        'postgresql://user:pass@pg.internal.example:5432/app',
      )

      // pool.connectionString with explicit cloudSqlConnectionName drops connectionString cleanly
      const poolSocketConfig = getPostgresConnectionConfig({
        cloudSqlConnectionName: 'proj:us-central1:socket-db',
        pool: {
          connectionString: 'postgresql://pooluser:pw@localhost:5432/pooldb?sslmode=verify-full',
        },
      })
      expect(poolSocketConfig.connectionString).toBeUndefined()
      expect(poolSocketConfig.host).toBe('/cloudsql/proj:us-central1:socket-db')
      expect(poolSocketConfig.user).toBe('pooluser')
      expect(poolSocketConfig.database).toBe('pooldb')
      expect(poolSocketConfig.ssl).toEqual({ rejectUnauthorized: true })
    })
  })

  describe('withFirebasePostgresDb', () => {
    const mockPayload = {
      config: { collections: [] },
      logger: { error: () => {}, info: () => {} },
    } as unknown as Payload

    it('creates a postgres adapter with resolved pool options', () => {
      const adapterObj = withFirebasePostgresDb({
        cloudSqlConnectionName: 'proj:us-central1:db',
        url: 'postgresql://user:pass@localhost:5432/app',
      })
      const adapter = adapterObj.init({ payload: mockPayload }) as unknown as PostgresAdapter

      expect(adapterObj.name).toBe('postgres')
      expect(adapter.poolOptions.connectionString).toBeUndefined()
      expect(adapter.poolOptions.user).toBe('user')
      expect(adapter.poolOptions.password).toBe('pass')
      expect(adapter.poolOptions.database).toBe('app')
      expect(adapter.poolOptions.host).toBe('/cloudsql/proj:us-central1:db')
      expect(adapter.poolOptions.max).toBe(5)
    })

    it('throws when Drizzle push: true targets the same schema managed by SQL Connect', () => {
      expect(() =>
        withFirebasePostgresDb({
          push: true,
          sqlConnect: { enabled: true },
        }),
      ).toThrow(/public.*schema\.gql|schema\.gql.*public/i)

      expect(() =>
        withFirebasePostgresDb({
          push: true,
          schemaName: 'app',
          sqlConnect: { enabled: true, schema: 'app' },
        }),
      ).toThrow(/app.*schema\.gql/i)
    })

    it('forces push: false when SQL Connect is enabled and push is omitted', () => {
      const adapterObj = withFirebasePostgresDb({
        sqlConnect: { enabled: true },
      })
      const adapter = adapterObj.init({ payload: mockPayload }) as unknown as PostgresAdapter

      expect(adapter.push).toBe(false)
    })

    it('allows push: true when SQL Connect allowConflictingPush is true or schemas differ', () => {
      const conflictingAllowed = withFirebasePostgresDb({
        push: true,
        sqlConnect: { allowConflictingPush: true, enabled: true },
      })
      const conflictingAdapter = conflictingAllowed.init({
        payload: mockPayload,
      }) as unknown as PostgresAdapter
      expect(conflictingAdapter.push).toBe(true)

      const isolatedSchemas = withFirebasePostgresDb({
        push: true,
        schemaName: 'payload',
        sqlConnect: { enabled: true, schema: 'public' },
      })
      const isolatedAdapter = isolatedSchemas.init({
        payload: mockPayload,
      }) as unknown as PostgresAdapter
      expect(isolatedAdapter.push).toBe(true)
      expect(isolatedAdapter.schemaName).toBe('payload')
    })

    it('defaults push: false in RUNTIME phase and production unless explicitly overridden', () => {
      process.env.DATABASE_URL_OIDC = 'postgresql://iam@10.0.0.2:5432/app'
      const runtimeAdapter = withFirebasePostgresDb().init({
        payload: mockPayload,
      }) as unknown as PostgresAdapter
      expect(runtimeAdapter.push).toBe(false)

      delete process.env.DATABASE_URL_OIDC
      vi.stubEnv('NODE_ENV', 'production')
      const prodAdapter = withFirebasePostgresDb().init({
        payload: mockPayload,
      }) as unknown as PostgresAdapter
      expect(prodAdapter.push).toBe(false)

      const overriddenAdapter = withFirebasePostgresDb({ push: true }).init({
        payload: mockPayload,
      }) as unknown as PostgresAdapter
      expect(overriddenAdapter.push).toBe(true)
    })
  })
})

describe('Firestore Enterprise MongoDB Operator Guard', () => {
  it('exports the expected unsupported operators list', () => {
    expect(UNSUPPORTED_FIRESTORE_MONGO_OPERATORS).toEqual(['$text', '$where', '$graphLookup'])
  })

  it('finds unsupported operators across nested queries and aggregation pipelines', () => {
    expect(findUnsupportedFirestoreOperators(null)).toEqual([])
    expect(findUnsupportedFirestoreOperators({ status: 'published', views: { $gt: 10 } })).toEqual(
      [],
    )

    expect(
      findUnsupportedFirestoreOperators({
        $and: [{ $text: { $search: 'firebase' } }, { $where: 'this.a > 1' }],
        nested: { $text: { $search: 'duplicate' } },
      }),
    ).toEqual(['$text', '$where'])

    expect(
      findUnsupportedFirestoreOperators([
        { $match: { active: true } },
        {
          $graphLookup: {
            as: 'hierarchy',
            connectFromField: 'parent',
            connectToField: '_id',
            from: 'categories',
            startWith: '$parent',
          },
        },
      ]),
    ).toEqual(['$graphLookup'])
  })

  it('handles circular structures without infinite recursion', () => {
    const circular: Record<string, unknown> = { status: 'ok' }
    circular.self = circular

    expect(findUnsupportedFirestoreOperators(circular)).toEqual([])
    expect(assertFirestoreCompatibleQuery(circular)).toBe(circular)
  })

  it('assertFirestoreCompatibleQuery returns valid queries and throws on unsupported operators', () => {
    const validQuery = { createdAt: { $gte: new Date('2026-01-01') }, status: 'published' }
    expect(assertFirestoreCompatibleQuery(validQuery)).toBe(validQuery)

    expect(() =>
      assertFirestoreCompatibleQuery({
        $text: { $search: 'payload' },
      }),
    ).toThrow(/\$text.*Firestore/i)

    expect(() =>
      assertFirestoreCompatibleQuery([
        { $match: { ok: true } },
        { $graphLookup: { from: 'users' } },
      ]),
    ).toThrow(/\$graphLookup/i)
  })
})
