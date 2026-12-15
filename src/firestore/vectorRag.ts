import type { App } from 'firebase-admin/app'
import type { Query } from 'firebase-admin/firestore'
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import { FieldValue } from 'firebase-admin/firestore'

import { getFirestoreInstance, stripUndefinedDeep } from './projection.js'

/**
 * Maximum vector dimensionality supported by Cloud Firestore Vector Search.
 */
export const MAX_FIRESTORE_VECTOR_DIMENSIONS = 2048

export type FirestoreVectorValue = ReturnType<typeof FieldValue.vector>

/**
 * Options for synchronizing Payload document embeddings into Cloud Firestore Vector Search.
 */
export interface VectorSyncOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * Firestore collection path (or resolver function). Defaults to the Payload collection slug.
   */
  collectionPath?: ((doc: Record<string, unknown>) => string) | string
  /**
   * Optional named Firestore database ID. Uses the default database when omitted.
   */
  databaseId?: string
  /**
   * Async embedding generator producing a numeric vector from extracted text.
   */
  embed: (text: string) => Promise<number[]>
  /**
   * Optional extra metadata extractor stored alongside text and embedding vector.
   */
  getMetadata?: (doc: Record<string, unknown>) => Record<string, unknown>
  /**
   * Extracts the source text to embed from the Payload document.
   */
  getText: (doc: Record<string, unknown>) => string
  /**
   * Maximum allowed embedding dimensions. Defaults to `2048` (`MAX_FIRESTORE_VECTOR_DIMENSIONS`).
   */
  maxDimensions?: number
  /**
   * Whether `docRef.set()` uses `{ merge: true }`. Defaults to `true`.
   */
  merge?: boolean
  /**
   * When `true`, deletes documents whose `_status !== 'published'` from the vector collection.
   */
  publishedOnly?: boolean
  /**
   * Firestore field name storing the source text. Defaults to `'text'`.
   */
  textField?: string
  /**
   * If `true`, rethrows errors instead of logging a warning. Defaults to `false`.
   */
  throwOnError?: boolean
  /**
   * Firestore field name storing the `VectorValue`. Defaults to `'embedding'`.
   */
  vectorField?: string
}

export interface VectorSyncHooks {
  afterChange: CollectionAfterChangeHook
  afterDelete: CollectionAfterDeleteHook
}

/**
 * Options for executing a k-NN vector similarity search in Cloud Firestore.
 */
export interface QueryNearestVectorsOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * Firestore collection path containing embedded vector documents.
   */
  collectionPath: string
  /**
   * Optional named Firestore database ID. Uses the default database when omitted.
   */
  databaseId?: string
  /**
   * Vector distance measure. Defaults to `'COSINE'`.
   */
  distanceMeasure?: 'COSINE' | 'DOT_PRODUCT' | 'EUCLIDEAN'
  /**
   * Field name populated on each returned snapshot with the computed vector distance.
   * Defaults to `'distance'`.
   */
  distanceResultField?: string
  /**
   * Optional distance threshold filter for Firestore `findNearest`.
   */
  distanceThreshold?: number
  /**
   * Async embedding generator used when `queryText` is passed without `queryVector`.
   */
  embed?: (text: string) => Promise<number[]>
  /**
   * Optional equality pre-filters applied via `.where(field, '==', value)` before `findNearest`.
   */
  filters?: Record<string, unknown>
  /**
   * Maximum number of nearest neighbors to return (up to 1000). Defaults to `10`.
   */
  limit?: number
  /**
   * Maximum allowed embedding dimensions. Defaults to `2048` (`MAX_FIRESTORE_VECTOR_DIMENSIONS`).
   */
  maxDimensions?: number
  /**
   * Natural-language query text embedded via `embed` when `queryVector` is not provided.
   */
  queryText?: string
  /**
   * Pre-computed query embedding vector. Takes precedence over `queryText`.
   */
  queryVector?: number[]
  /**
   * Firestore field name storing the indexed `VectorValue`. Defaults to `'embedding'`.
   */
  vectorField?: string
}

export interface NearestVectorMatch {
  data: Record<string, unknown>
  distance: number | undefined
  id: string
}

/**
 * Validates that an embedding vector is a non-empty array of finite numbers
 * with dimensionality `<= maxDimensions` (Firestore limit is 2048).
 */
export function validateEmbeddingDimensions(
  embedding: number[],
  maxDimensions: number = MAX_FIRESTORE_VECTOR_DIMENSIONS,
): number[] {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error('Embedding vector must be a non-empty array of finite numbers.')
  }

  if (maxDimensions <= 0 || !Number.isInteger(maxDimensions)) {
    throw new Error(`Invalid maxDimensions (${String(maxDimensions)}): must be a positive integer.`)
  }

  if (embedding.length > maxDimensions) {
    throw new Error(
      `Embedding vector has ${embedding.length} dimensions, exceeding the Firestore maximum of ${maxDimensions}.`,
    )
  }

  for (let i = 0; i < embedding.length; i += 1) {
    if (typeof embedding[i] !== 'number' || !Number.isFinite(embedding[i])) {
      throw new Error(`Embedding vector contains non-finite value at index ${i}.`)
    }
  }

  return embedding
}

/**
 * Validates embedding dimensions and converts a numeric array into a Firestore `VectorValue`.
 */
export function toFirestoreVector(
  embedding: number[],
  maxDimensions: number = MAX_FIRESTORE_VECTOR_DIMENSIONS,
): FirestoreVectorValue {
  const valid = validateEmbeddingDimensions(embedding, maxDimensions)
  return FieldValue.vector(valid)
}

function extractVectorDocId(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

function resolveVectorCollectionPath(
  optionPath: VectorSyncOptions['collectionPath'],
  doc: Record<string, unknown>,
  fallbackSlug?: string,
): string {
  if (typeof optionPath === 'function') {
    return optionPath(doc)
  }
  if (typeof optionPath === 'string' && optionPath.trim()) {
    return optionPath.trim()
  }
  return fallbackSlug || 'vectors'
}

/**
 * Creates Payload `afterChange` and `afterDelete` hooks that generate embeddings for documents
 * and store them as Firestore `VectorValue`s for RAG / semantic search.
 *
 * Set `context.skipFirestoreSync = true` or `context.skipVectorSync = true` to bypass syncing.
 */
export function createVectorSyncHooks(options: VectorSyncOptions): VectorSyncHooks {
  const textField = options.textField || 'text'
  const vectorField = options.vectorField || 'embedding'
  const maxDimensions = options.maxDimensions ?? MAX_FIRESTORE_VECTOR_DIMENSIONS

  const afterChange: CollectionAfterChangeHook = async ({
    collection,
    context,
    doc,
    operation,
    previousDoc,
    req,
  }) => {
    if (
      context?.skipFirestoreSync ||
      context?.skipVectorSync ||
      req?.context?.skipFirestoreSync ||
      req?.context?.skipVectorSync
    ) {
      return doc
    }

    if (!doc || typeof doc !== 'object') {
      return doc
    }

    const record = doc as Record<string, unknown>
    const docId = extractVectorDocId(record.id)
    if (!docId) {
      return doc
    }

    try {
      const firestore = getFirestoreInstance(options.app, options.databaseId)
      const path = resolveVectorCollectionPath(options.collectionPath, record, collection?.slug)
      const docRef = firestore.collection(path).doc(docId)

      if (
        typeof options.collectionPath === 'function' &&
        previousDoc &&
        typeof previousDoc === 'object'
      ) {
        const prevPath = resolveVectorCollectionPath(
          options.collectionPath,
          previousDoc as Record<string, unknown>,
          collection?.slug,
        )
        if (prevPath && prevPath !== path) {
          await firestore.collection(prevPath).doc(docId).delete()
        }
      }

      if (options.publishedOnly && record._status && record._status !== 'published') {
        if (req?.query?.autosave === 'true') {
          return doc
        }
        if (
          operation === 'update' &&
          collection?.slug &&
          typeof req?.payload?.findByID === 'function'
        ) {
          const liveDoc = (await req.payload.findByID({
            id: docId,
            collection: collection.slug,
            depth: 0,
            disableErrors: true,
            draft: false,
            overrideAccess: true,
            req,
          })) as { _status?: string } | null | undefined
          if (liveDoc?._status === 'published') {
            return doc
          }
        }
        await docRef.delete()
        return doc
      }

      const text = options.getText(record)
      if (typeof text !== 'string' || !text.trim()) {
        return doc
      }

      const embedding = await options.embed(text)
      const vector = toFirestoreVector(embedding, maxDimensions)

      const metadata = options.getMetadata
        ? (stripUndefinedDeep(options.getMetadata(record)) as Record<string, unknown>)
        : {}

      await docRef.set(
        {
          ...metadata,
          [textField]: text,
          [vectorField]: vector,
        },
        { merge: options.merge ?? true },
      )
    } catch (error) {
      if (options.throwOnError) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      req?.payload?.logger?.warn(
        `[plugin-firebase] Failed to sync vector embedding for document "${docId}": ${message}`,
      )
    }

    return doc
  }

  const afterDelete: CollectionAfterDeleteHook = async ({ id, collection, context, doc, req }) => {
    if (
      context?.skipFirestoreSync ||
      context?.skipVectorSync ||
      req?.context?.skipFirestoreSync ||
      req?.context?.skipVectorSync
    ) {
      return doc
    }

    const record = (doc && typeof doc === 'object' ? doc : { id }) as Record<string, unknown>
    const docId = extractVectorDocId(record.id) || extractVectorDocId(id)
    if (!docId) {
      return doc
    }

    try {
      const firestore = getFirestoreInstance(options.app, options.databaseId)
      const path = resolveVectorCollectionPath(options.collectionPath, record, collection?.slug)
      await firestore.collection(path).doc(docId).delete()
    } catch (error) {
      if (options.throwOnError) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      req?.payload?.logger?.warn(
        `[plugin-firebase] Failed to delete vector document "${docId}" from Firestore: ${message}`,
      )
    }

    return doc
  }

  return {
    afterChange,
    afterDelete,
  }
}

/**
 * Queries Cloud Firestore for the nearest vector documents matching `queryVector` or `queryText`.
 */
export async function queryNearestVectors(
  options: QueryNearestVectorsOptions,
): Promise<NearestVectorMatch[]> {
  const maxDimensions = options.maxDimensions ?? MAX_FIRESTORE_VECTOR_DIMENSIONS

  let rawVector: number[]
  if (options.queryVector) {
    rawVector = options.queryVector
  } else if (options.queryText !== undefined && options.embed) {
    rawVector = await options.embed(options.queryText)
  } else {
    throw new Error('Either queryVector or both queryText and embed must be provided.')
  }

  const validVector = validateEmbeddingDimensions(rawVector, maxDimensions)
  const firestore = getFirestoreInstance(options.app, options.databaseId)
  let query: Query = firestore.collection(options.collectionPath)

  if (options.filters) {
    for (const [field, value] of Object.entries(options.filters)) {
      if (value !== undefined) {
        query = query.where(field, '==', value)
      }
    }
  }

  const distanceResultField = options.distanceResultField ?? 'distance'
  const vectorQuery = query.findNearest({
    distanceMeasure: options.distanceMeasure ?? 'COSINE',
    distanceResultField,
    ...(options.distanceThreshold !== undefined
      ? { distanceThreshold: options.distanceThreshold }
      : {}),
    limit: options.limit ?? 10,
    queryVector: FieldValue.vector(validVector),
    vectorField: options.vectorField ?? 'embedding',
  })

  const snapshot = await vectorQuery.get()

  return snapshot.docs.map((docSnap) => {
    const rawData = docSnap.data() as Record<string, unknown>
    const distanceValue = rawData[distanceResultField]
    return {
      id: docSnap.id,
      data: rawData,
      distance: typeof distanceValue === 'number' ? distanceValue : undefined,
    }
  })
}
