export {
  assertFirestoreCompatibleQuery,
  findUnsupportedFirestoreOperators,
  UNSUPPORTED_FIRESTORE_MONGO_OPERATORS,
} from './firestoreGuard.js'
export {
  type DatabasePhase,
  getDatabasePhase,
  getDatabaseUrl,
  hasLiveDatabaseConfig,
  isDevEnvironment,
} from './helpers.js'
export { type FirebaseDbOptions, withFirebaseDb } from './withFirebaseDb.js'
export { compatibilityOptions } from '@payloadcms/db-mongodb'
