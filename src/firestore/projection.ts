import type { App } from 'firebase-admin/app'
import type { Firestore } from 'firebase-admin/firestore'
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import { getFirestore } from 'firebase-admin/firestore'

import '../lib/firebase-admin.js'

/**
 * Options for projecting Payload CMS collection documents into Cloud Firestore.
 */
export interface FirestoreProjectionOptions {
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
   * Whether `docRef.set()` uses `{ merge: true }`. Defaults to `true`.
   */
  merge?: boolean
  /**
   * Field names to omit from the projected Firestore document.
   */
  omitFields?: string[]
  /**
   * Optional allow-list of field names to project into Firestore.
   */
  pickFields?: string[]
  /**
   * When `true`, documents with `_status !== 'published'` are deleted from Firestore
   * so unpublished drafts never leak to real-time clients.
   */
  publishedOnly?: boolean
  /**
   * If `true`, rethrows Firestore errors instead of logging a warning. Defaults to `false`.
   */
  throwOnError?: boolean
  /**
   * Optional transformer applied to the filtered document prior to writing to Firestore.
   */
  transform?: (doc: Record<string, unknown>) => Record<string, unknown>
}

export interface FirestoreProjectionHooks {
  afterChange: CollectionAfterChangeHook
  afterDelete: CollectionAfterDeleteHook
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const proto = Object.getPrototypeOf(value) as null | object
  return proto === Object.prototype || proto === null
}

/**
 * Recursively removes `undefined` properties from plain objects and `undefined` items from arrays
 * so Firestore `set()` never throws on `undefined` fields, while preserving special instances
 * such as `Date`, `Timestamp`, `FieldValue`, and `VectorValue`.
 */
export function stripUndefinedDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    const cleaned: unknown[] = []
    for (const item of value) {
      if (item === undefined) {
        continue
      }
      cleaned.push(stripUndefinedDeep(item))
    }
    return cleaned
  }

  if (isPlainObject(value)) {
    const cleaned: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        continue
      }
      cleaned[key] = stripUndefinedDeep(entry)
    }
    return cleaned
  }

  return value
}

function extractDocId(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

export function getFirestoreInstance(app?: App, databaseId?: string): Firestore {
  if (app && databaseId) {
    return getFirestore(app, databaseId)
  }
  if (app) {
    return getFirestore(app)
  }
  if (databaseId) {
    return getFirestore(databaseId)
  }
  return getFirestore()
}

function resolveCollectionPath(
  optionPath: FirestoreProjectionOptions['collectionPath'],
  doc: Record<string, unknown>,
  fallbackSlug?: string,
): string {
  if (typeof optionPath === 'function') {
    return optionPath(doc)
  }
  if (typeof optionPath === 'string' && optionPath.trim()) {
    return optionPath.trim()
  }
  return fallbackSlug || 'documents'
}

function buildProjectedDocument(
  doc: Record<string, unknown>,
  options: FirestoreProjectionOptions,
): Record<string, unknown> {
  let projected: Record<string, unknown>

  if (options.pickFields) {
    projected = {}
    for (const field of options.pickFields) {
      if (field in doc) {
        projected[field] = doc[field]
      }
    }
  } else {
    projected = { ...doc }
  }

  if (options.omitFields) {
    for (const field of options.omitFields) {
      delete projected[field]
    }
  }

  if (options.transform) {
    projected = options.transform(projected)
  }

  return stripUndefinedDeep(projected) as Record<string, unknown>
}

/**
 * Creates Payload `afterChange` and `afterDelete` collection hooks that project documents
 * into Cloud Firestore for real-time listeners and offline-first client sync.
 *
 * Set `context.skipFirestoreSync = true` (on hook `context` or `req.context`) to bypass syncing.
 */
export function createFirestoreProjectionHooks(
  options: FirestoreProjectionOptions = {},
): FirestoreProjectionHooks {
  const afterChange: CollectionAfterChangeHook = async ({
    collection,
    context,
    doc,
    operation,
    previousDoc,
    req,
  }) => {
    if (context?.skipFirestoreSync || req?.context?.skipFirestoreSync) {
      return doc
    }

    if (!doc || typeof doc !== 'object') {
      return doc
    }

    const record = doc as Record<string, unknown>
    const docId = extractDocId(record.id)
    if (!docId) {
      return doc
    }

    try {
      const firestore = getFirestoreInstance(options.app, options.databaseId)
      const path = resolveCollectionPath(options.collectionPath, record, collection?.slug)
      const docRef = firestore.collection(path).doc(docId)

      if (
        typeof options.collectionPath === 'function' &&
        previousDoc &&
        typeof previousDoc === 'object'
      ) {
        const prevPath = resolveCollectionPath(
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

      const data = buildProjectedDocument(record, options)
      await docRef.set(data, { merge: options.merge ?? true })
    } catch (error) {
      if (options.throwOnError) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      req?.payload?.logger?.warn(
        `[plugin-firebase] Failed to project document "${docId}" to Firestore: ${message}`,
      )
    }

    return doc
  }

  const afterDelete: CollectionAfterDeleteHook = async ({ id, collection, context, doc, req }) => {
    if (context?.skipFirestoreSync || req?.context?.skipFirestoreSync) {
      return doc
    }

    const record = (doc && typeof doc === 'object' ? doc : { id }) as Record<string, unknown>
    const docId = extractDocId(record.id) || extractDocId(id)
    if (!docId) {
      return doc
    }

    try {
      const firestore = getFirestoreInstance(options.app, options.databaseId)
      const path = resolveCollectionPath(options.collectionPath, record, collection?.slug)
      await firestore.collection(path).doc(docId).delete()
    } catch (error) {
      if (options.throwOnError) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      req?.payload?.logger?.warn(
        `[plugin-firebase] Failed to delete projected document "${docId}" from Firestore: ${message}`,
      )
    }

    return doc
  }

  return {
    afterChange,
    afterDelete,
  }
}
