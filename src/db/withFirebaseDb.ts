import { compatibilityOptions, mongooseAdapter } from '@payloadcms/db-mongodb'

import { getDatabaseUrl } from './helpers.js'

export {
  assertFirestoreCompatibleQuery,
  findUnsupportedFirestoreOperators,
  UNSUPPORTED_FIRESTORE_MONGO_OPERATORS,
} from './firestoreGuard.js'

export interface FirebaseDbOptions {
  [key: string]: unknown
  /**
   * Additional Mongoose connection options (e.g. timeouts, pool sizes, ssl).
   */
  connectOptions?: Record<string, unknown>
  /**
   * Fallback connection URL when no environment variables are set.
   * Defaults to 'mongodb://127.0.0.1:27017/payload'.
   */
  defaultUrl?: string
  /**
   * Explicitly enable or disable Firestore compatibility options.
   * By default, auto-detected if the resolved database URL contains 'firestore'.
   */
  firestore?: boolean
  /**
   * Explicit database connection URL override.
   */
  url?: false | string
}

/**
 * Wraps a Payload CMS database adapter configuration for Firebase App Hosting / GCP Cloud Run.
 * Automatically resolves Database phase (Runtime, Cloud Build, or Local Dev) and applies
 * Firestore compatibility options when connecting to Firestore / DocumentDB endpoints.
 */
export function withFirebaseDb(
  adapterOptions: FirebaseDbOptions = {},
  options: FirebaseDbOptions = {},
) {
  const dbUrl =
    (typeof adapterOptions.url === 'string' ? adapterOptions.url : undefined) ||
    getDatabaseUrl(options.defaultUrl || adapterOptions.defaultUrl)

  const isFirestore =
    typeof options.firestore === 'boolean'
      ? options.firestore
      : typeof adapterOptions.firestore === 'boolean'
        ? adapterOptions.firestore
        : dbUrl.toLowerCase().includes('firestore')

  const {
    connectOptions: adapterConnectOptions,
    defaultUrl: _adapterDefaultUrl,
    firestore: _adapterFirestore,
    url: _adapterUrl,
    ...restAdapterOptions
  } = adapterOptions

  return mongooseAdapter({
    url: dbUrl,
    ...restAdapterOptions,
    ...(isFirestore ? compatibilityOptions.firestore : {}),
    connectOptions: {
      connectTimeoutMS: 30000,
      maxPoolSize: 10,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 30000,
      socketTimeoutMS: 45000,
      ...(isFirestore ? { autoIndex: false } : {}),
      ...(adapterConnectOptions as Record<string, unknown>),
    },
  })
}
