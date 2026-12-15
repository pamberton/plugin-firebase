import type { MongooseAdapter } from '@payloadcms/db-mongodb'
import type { Payload } from 'payload'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  compatibilityOptions,
  getDatabasePhase,
  getDatabaseUrl,
  hasLiveDatabaseConfig,
  isDevEnvironment,
  withFirebaseDb,
} from '../db/index.js'

describe('Database Configuration Utilities', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.DATABASE_URL
    delete process.env.DATABASE_URL_OIDC
    delete process.env.DATABASE_URI
    delete process.env.DATABASE_URI_OIDC
    delete process.env.DATABASE_URL_BUILD
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('should identify LOCAL_DEV when no database environment variables are set', () => {
    expect(hasLiveDatabaseConfig()).toBe(false)
    expect(isDevEnvironment()).toBe(true)
    expect(getDatabasePhase()).toBe('LOCAL_DEV')
    expect(getDatabaseUrl()).toBe('mongodb://127.0.0.1:27017/payload')
  })

  it('should identify LOCAL_DEV when DATABASE_URL points to localhost', () => {
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27017/payload'
    expect(hasLiveDatabaseConfig()).toBe(false)
    expect(isDevEnvironment()).toBe(true)
    expect(getDatabasePhase()).toBe('LOCAL_DEV')
    expect(getDatabaseUrl()).toBe('mongodb://127.0.0.1:27017/payload')

    process.env.DATABASE_URL = 'mongodb://[::1]:27017/payload'
    expect(hasLiveDatabaseConfig()).toBe(false)
    expect(getDatabasePhase()).toBe('LOCAL_DEV')
  })

  it('should prioritize DATABASE_URL_OIDC over DATABASE_URL for runtime OIDC access', () => {
    process.env.DATABASE_URL =
      'mongodb://cloud-build:pass@firestore.goog:443/payload?authMechanism=SCRAM-SHA-256'
    process.env.DATABASE_URL_OIDC =
      'mongodb://firestore.goog:443/payload?authMechanism=MONGODB-OIDC'

    expect(hasLiveDatabaseConfig()).toBe(true)
    expect(isDevEnvironment()).toBe(false)
    expect(getDatabasePhase()).toBe('RUNTIME')
    expect(getDatabaseUrl()).toBe('mongodb://firestore.goog:443/payload?authMechanism=MONGODB-OIDC')
  })

  it('should use DATABASE_URL (SCRAM in Cloud Build) when DATABASE_URL_OIDC is absent', () => {
    process.env.DATABASE_URL =
      'mongodb://cloud-build:pass@firestore.goog:443/payload?authMechanism=SCRAM-SHA-256'

    expect(hasLiveDatabaseConfig()).toBe(true)
    expect(isDevEnvironment()).toBe(false)
    expect(getDatabasePhase()).toBe('BUILD')
    expect(getDatabaseUrl()).toBe(
      'mongodb://cloud-build:pass@firestore.goog:443/payload?authMechanism=SCRAM-SHA-256',
    )
  })

  it('should fall back to DATABASE_URL_BUILD if DATABASE_URL is not set', () => {
    process.env.DATABASE_URL_BUILD = 'mongodb://user:pass@build-host:443/payload'

    expect(hasLiveDatabaseConfig()).toBe(true)
    expect(isDevEnvironment()).toBe(false)
    expect(getDatabasePhase()).toBe('BUILD')
    expect(getDatabaseUrl()).toBe('mongodb://user:pass@build-host:443/payload')
  })

  it('should support DATABASE_URI and DATABASE_URI_OIDC aliases', () => {
    process.env.DATABASE_URI = 'mongodb://direct-url:27017/payload'
    expect(getDatabaseUrl()).toBe('mongodb://direct-url:27017/payload')

    process.env.DATABASE_URI_OIDC = 'mongodb://oidc-url:443/payload'
    expect(getDatabaseUrl()).toBe('mongodb://oidc-url:443/payload')
    expect(getDatabasePhase()).toBe('RUNTIME')
  })
})

describe('withFirebaseDb Adapter Wrapper', () => {
  const mockPayload = {
    config: { collections: [] },
    logger: { error: () => {}, info: () => {} },
  } as unknown as Payload

  it('should export compatibilityOptions from db module', () => {
    expect(compatibilityOptions).toBeDefined()
    expect(compatibilityOptions.firestore).toBeDefined()
    expect(compatibilityOptions.firestore.ensureIndexes).toBe(false)
  })

  it('should apply Firestore compatibility options and autoIndex: false when URL contains firestore', () => {
    const adapterObj = withFirebaseDb({
      url: 'mongodb://inst.asia-southeast1.firestore.goog:443/payload',
    })
    const adapter = adapterObj.init({ payload: mockPayload }) as unknown as MongooseAdapter

    expect(adapter.ensureIndexes).toBe(false)
    expect(adapter.disableIndexHints).toBe(true)
    expect(adapter.useAlternativeDropDatabase).toBe(true)
    expect(adapter.useBigIntForNumberIDs).toBe(true)
    expect(adapter.useJoinAggregations).toBe(false)
    expect(adapter.usePipelineInSortLookup).toBe(false)
    expect(adapter.transactionOptions).toBeUndefined()
    expect(adapter.connectOptions?.autoIndex).toBe(false)
  })

  it('should enforce ensureIndexes: false on Firestore even if adapterOptions specifies ensureIndexes: true', () => {
    const adapterObj = withFirebaseDb({
      ensureIndexes: true,
      url: 'mongodb://inst.asia-southeast1.firestore.goog:443/payload',
    })
    const adapter = adapterObj.init({ payload: mockPayload }) as unknown as MongooseAdapter

    expect(adapter.ensureIndexes).toBe(false)
    expect(adapter.connectOptions?.autoIndex).toBe(false)
  })

  it('should apply Firestore compatibility options when firestore: true is explicitly passed', () => {
    const adapterObj = withFirebaseDb({
      firestore: true,
      url: 'mongodb://127.0.0.1:27017/payload',
    })
    const adapter = adapterObj.init({ payload: mockPayload }) as unknown as MongooseAdapter

    expect(adapter.ensureIndexes).toBe(false)
    expect(adapter.disableIndexHints).toBe(true)
    expect(adapter.connectOptions?.autoIndex).toBe(false)
  })

  it('should disable Firestore compatibility when firestore: false is explicitly passed', () => {
    const adapterObj = withFirebaseDb({
      ensureIndexes: true,
      firestore: false,
      url: 'mongodb://inst.asia-southeast1.firestore.goog:443/payload',
    })
    const adapter = adapterObj.init({ payload: mockPayload }) as unknown as MongooseAdapter

    expect(adapter.ensureIndexes).toBe(true)
    expect(adapter.disableIndexHints).toBe(false)
    expect(adapter.connectOptions?.autoIndex).toBeUndefined()
  })

  it('should not apply Firestore compatibility options on localhost MongoDB by default', () => {
    const adapterObj = withFirebaseDb({ url: 'mongodb://127.0.0.1:27017/payload' })
    const adapter = adapterObj.init({ payload: mockPayload }) as unknown as MongooseAdapter

    expect(adapter.ensureIndexes).toBe(false)
    expect(adapter.disableIndexHints).toBe(false)
    expect(adapter.useJoinAggregations).toBe(true)
    expect(adapter.connectOptions?.autoIndex).toBeUndefined()
  })
})
