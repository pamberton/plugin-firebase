import type { PayloadRequest, SanitizedCollectionConfig } from 'payload'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createFirestoreProjectionHooks,
  createVectorSyncHooks,
  MAX_FIRESTORE_VECTOR_DIMENSIONS,
  queryNearestVectors,
  stripUndefinedDeep,
  toFirestoreVector,
  validateEmbeddingDimensions,
} from '../firestore/index.js'

const mockSet = vi.fn()
const mockDelete = vi.fn()
const mockDoc = vi.fn(() => ({
  delete: mockDelete,
  set: mockSet,
}))
const mockFindNearestGet = vi.fn()
const mockFindNearest = vi.fn(() => ({
  get: mockFindNearestGet,
}))
const mockWhere = vi.fn()
const mockCollection = vi.fn()
const mockGetFirestore = vi.fn()
const mockVector = vi.fn((values: number[]) => ({
  _values: values,
  toArray: () => values,
}))

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    vector: (values: number[]) => mockVector(values),
  },
  getFirestore: (...args: unknown[]) => mockGetFirestore(...args),
}))

describe('Firestore projection & Vector RAG helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    const queryChain = {
      findNearest: mockFindNearest,
      where: mockWhere,
    }
    mockWhere.mockReturnValue(queryChain)
    mockCollection.mockReturnValue({
      doc: mockDoc,
      findNearest: mockFindNearest,
      where: mockWhere,
    })
    mockGetFirestore.mockReturnValue({
      collection: mockCollection,
    })
  })

  describe('stripUndefinedDeep', () => {
    it('recursively removes undefined object keys and undefined array elements while preserving Dates', () => {
      const createdAt = new Date('2026-12-01T00:00:00.000Z')
      const input = {
        a: 1,
        b: undefined,
        createdAt,
        items: ['x', undefined, { drop: undefined, keep: true }],
        nested: {
          keepNull: null,
          removeMe: undefined,
        },
      }

      expect(stripUndefinedDeep(input)).toEqual({
        a: 1,
        createdAt,
        items: ['x', { keep: true }],
        nested: {
          keepNull: null,
        },
      })
    })
  })

  describe('createFirestoreProjectionHooks', () => {
    it('skips projection when skipFirestoreSync is set on context or req.context', async () => {
      const { afterChange, afterDelete } = createFirestoreProjectionHooks()
      const doc = { id: 'post-1', title: 'Hello' }

      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: { skipFirestoreSync: true },
        data: doc,
        doc,
        operation: 'create',
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      await afterDelete({
        id: 'post-1',
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        doc,
        req: { context: { skipFirestoreSync: true } } as unknown as PayloadRequest,
      })

      expect(mockSet).not.toHaveBeenCalled()
      expect(mockDelete).not.toHaveBeenCalled()
    })

    it('projects sanitized documents to Firestore and supports pickFields, omitFields, transform, and databaseId', async () => {
      mockSet.mockResolvedValueOnce(undefined)

      const { afterChange } = createFirestoreProjectionHooks({
        collectionPath: (d) => `tenants/${String(d.tenant)}/posts`,
        databaseId: 'analytics-db',
        merge: false,
        omitFields: ['secret'],
        pickFields: ['id', 'title', 'secret', 'tenant', 'optional'],
        transform: (d) => ({ ...d, projected: true }),
      })

      const doc = {
        id: 'doc-42',
        ignored: 'nope',
        optional: undefined,
        secret: 'hidden',
        tenant: 'acme',
        title: 'Launch',
      }

      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        data: doc,
        doc,
        operation: 'update',
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(mockGetFirestore).toHaveBeenCalledWith('analytics-db')
      expect(mockCollection).toHaveBeenCalledWith('tenants/acme/posts')
      expect(mockDoc).toHaveBeenCalledWith('doc-42')
      expect(mockSet).toHaveBeenCalledWith(
        {
          id: 'doc-42',
          projected: true,
          tenant: 'acme',
          title: 'Launch',
        },
        { merge: false },
      )
    })

    it('deletes unpublished drafts when publishedOnly is true and deletes on afterDelete', async () => {
      mockDelete.mockResolvedValue(undefined)
      const { afterChange, afterDelete } = createFirestoreProjectionHooks({
        publishedOnly: true,
      })

      const draftDoc = {
        id: 'post-draft',
        _status: 'draft',
        title: 'Unpublished',
      }

      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        data: draftDoc,
        doc: draftDoc,
        operation: 'update',
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(mockCollection).toHaveBeenCalledWith('posts')
      expect(mockDoc).toHaveBeenCalledWith('post-draft')
      expect(mockDelete).toHaveBeenCalledTimes(1)
      expect(mockSet).not.toHaveBeenCalled()

      await afterDelete({
        id: 'post-draft',
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        doc: { id: 'post-draft' },
        req: { context: {} } as PayloadRequest,
      })

      expect(mockDelete).toHaveBeenCalledTimes(2)
    })

    it('preserves live Firestore doc on draft/autosave over published doc and cleans up stale path on dynamic collectionPath change', async () => {
      mockDelete.mockResolvedValue(undefined)
      mockSet.mockResolvedValue(undefined)

      const findByIDMock = vi.fn().mockResolvedValue({ id: 'post-1', _status: 'published' })
      const { afterChange } = createFirestoreProjectionHooks({
        collectionPath: (d) => `tenants/${String(d.tenant)}/posts`,
        publishedOnly: true,
      })

      // Autosave draft -> preserved
      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        data: { _status: 'draft', tenant: 'acme' },
        doc: { id: 'post-1', _status: 'draft', tenant: 'acme' },
        operation: 'update',
        previousDoc: { id: 'post-1', _status: 'published', tenant: 'acme' },
        req: { context: {}, query: { autosave: 'true' } } as unknown as PayloadRequest,
      })
      expect(mockDelete).not.toHaveBeenCalled()

      // Non-autosave draft edit while live non-draft doc is still published -> preserved
      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        data: { _status: 'draft', tenant: 'acme' },
        doc: { id: 'post-1', _status: 'draft', tenant: 'acme' },
        operation: 'update',
        previousDoc: { id: 'post-1', _status: 'published', tenant: 'acme' },
        req: {
          context: {},
          payload: { findByID: findByIDMock },
        } as unknown as PayloadRequest,
      })
      expect(findByIDMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'post-1', collection: 'posts', draft: false }),
      )
      expect(mockDelete).not.toHaveBeenCalled()

      // Tenant move deletes old Firestore path document
      await afterChange({
        collection: { slug: 'posts' } as SanitizedCollectionConfig,
        context: {},
        data: { _status: 'published', tenant: 'beta' },
        doc: { id: 'post-1', _status: 'published', tenant: 'beta' },
        operation: 'update',
        previousDoc: { id: 'post-1', _status: 'published', tenant: 'acme' },
        req: { context: {} } as PayloadRequest,
      })
      expect(mockCollection).toHaveBeenCalledWith('tenants/acme/posts')
      expect(mockDelete).toHaveBeenCalledTimes(1)
      expect(mockCollection).toHaveBeenCalledWith('tenants/beta/posts')
      expect(mockSet).toHaveBeenCalledTimes(1)
    })
  })

  describe('Vector RAG helpers', () => {
    it('validates embedding dimensions up to MAX_FIRESTORE_VECTOR_DIMENSIONS (2048)', () => {
      expect(MAX_FIRESTORE_VECTOR_DIMENSIONS).toBe(2048)
      expect(validateEmbeddingDimensions([0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])

      const maxVec = Array.from({ length: 2048 }, () => 0.5)
      expect(validateEmbeddingDimensions(maxVec)).toHaveLength(2048)

      const tooLarge = Array.from({ length: 2049 }, () => 0.5)
      expect(() => validateEmbeddingDimensions(tooLarge)).toThrow(
        'exceeding the Firestore maximum of 2048',
      )
      expect(() => validateEmbeddingDimensions([])).toThrow('non-empty array')
      expect(() => validateEmbeddingDimensions([0.1, Number.NaN])).toThrow('non-finite value')
    })

    it('creates Firestore VectorValue via toFirestoreVector', () => {
      const vec = toFirestoreVector([0.25, 0.75])
      expect(mockVector).toHaveBeenCalledWith([0.25, 0.75])
      expect(vec.toArray()).toEqual([0.25, 0.75])
    })

    it('syncs document embeddings on afterChange and deletes on draft/afterDelete', async () => {
      mockSet.mockResolvedValueOnce(undefined)
      mockDelete.mockResolvedValue(undefined)

      const embed = vi.fn(() => Promise.resolve([0.1, 0.9]))
      const { afterChange, afterDelete } = createVectorSyncHooks({
        collectionPath: 'knowledge_vectors',
        embed,
        getMetadata: (d) => ({ category: d.category, empty: undefined }),
        getText: (d) => (typeof d.body === 'string' ? d.body : ''),
        publishedOnly: true,
        textField: 'content',
        vectorField: 'vec',
      })

      const publishedDoc = {
        id: 'kb-1',
        _status: 'published',
        body: 'Payload CMS + Firebase guide',
        category: 'docs',
      }

      await afterChange({
        collection: { slug: 'kb' } as SanitizedCollectionConfig,
        context: {},
        data: publishedDoc,
        doc: publishedDoc,
        operation: 'create',
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(embed).toHaveBeenCalledWith('Payload CMS + Firebase guide')
      expect(mockCollection).toHaveBeenCalledWith('knowledge_vectors')
      expect(mockDoc).toHaveBeenCalledWith('kb-1')
      expect(mockSet).toHaveBeenCalledWith(
        {
          category: 'docs',
          content: 'Payload CMS + Firebase guide',
          vec: expect.objectContaining({ _values: [0.1, 0.9] }),
        },
        { merge: true },
      )

      const draftDoc = {
        id: 'kb-1',
        _status: 'draft',
        body: 'Draft text',
      }
      await afterChange({
        collection: { slug: 'kb' } as SanitizedCollectionConfig,
        context: {},
        data: draftDoc,
        doc: draftDoc,
        operation: 'update',
        previousDoc: publishedDoc,
        req: { context: {} } as PayloadRequest,
      })
      expect(mockDelete).toHaveBeenCalledTimes(1)

      await afterDelete({
        id: 'kb-1',
        collection: { slug: 'kb' } as SanitizedCollectionConfig,
        context: {},
        doc: publishedDoc,
        req: { context: {} } as PayloadRequest,
      })
      expect(mockDelete).toHaveBeenCalledTimes(2)
    })

    it('queries nearest vectors using queryText, equality filters, and findNearest', async () => {
      const embed = vi.fn(() => Promise.resolve([0.5, 0.5, 0.5]))
      mockFindNearestGet.mockResolvedValueOnce({
        docs: [
          {
            id: 'kb-1',
            data: () => ({
              distance: 0.04,
              tenant: 'acme',
              text: 'Closest match',
            }),
          },
          {
            id: 'kb-2',
            data: () => ({
              distance: 0.18,
              tenant: 'acme',
              text: 'Second match',
            }),
          },
        ],
      })

      const results = await queryNearestVectors({
        collectionPath: 'knowledge_vectors',
        databaseId: 'rag-db',
        distanceMeasure: 'COSINE',
        distanceResultField: 'distance',
        embed,
        filters: { published: true, tenant: 'acme' },
        limit: 5,
        queryText: 'how to configure firebase',
        vectorField: 'embedding',
      })

      expect(mockGetFirestore).toHaveBeenCalledWith('rag-db')
      expect(mockCollection).toHaveBeenCalledWith('knowledge_vectors')
      expect(mockWhere).toHaveBeenCalledWith('published', '==', true)
      expect(mockWhere).toHaveBeenCalledWith('tenant', '==', 'acme')
      expect(embed).toHaveBeenCalledWith('how to configure firebase')
      expect(mockFindNearest).toHaveBeenCalledWith({
        distanceMeasure: 'COSINE',
        distanceResultField: 'distance',
        limit: 5,
        queryVector: expect.objectContaining({ _values: [0.5, 0.5, 0.5] }),
        vectorField: 'embedding',
      })
      expect(results).toEqual([
        {
          id: 'kb-1',
          data: { distance: 0.04, tenant: 'acme', text: 'Closest match' },
          distance: 0.04,
        },
        {
          id: 'kb-2',
          data: { distance: 0.18, tenant: 'acme', text: 'Second match' },
          distance: 0.18,
        },
      ])
    })

    it('rejects query vectors exceeding 2048 dimensions', async () => {
      const oversized = Array.from({ length: 2049 }, () => 0.1)
      await expect(
        queryNearestVectors({
          collectionPath: 'knowledge_vectors',
          queryVector: oversized,
        }),
      ).rejects.toThrow('exceeding the Firestore maximum of 2048')
    })
  })
})
