export {
  createFirestoreProjectionHooks,
  type FirestoreProjectionHooks,
  type FirestoreProjectionOptions,
  stripUndefinedDeep,
} from './projection.js'
export {
  createVectorSyncHooks,
  type FirestoreVectorValue,
  MAX_FIRESTORE_VECTOR_DIMENSIONS,
  type NearestVectorMatch,
  queryNearestVectors,
  type QueryNearestVectorsOptions,
  toFirestoreVector,
  validateEmbeddingDimensions,
  type VectorSyncHooks,
  type VectorSyncOptions,
} from './vectorRag.js'
