import type { CollectionConfig, Config, PayloadRequest } from 'payload'

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  bucketMock,
  deleteMock,
  existsMock,
  fileMock,
  getMetadataMock,
  getSignedUrlMock,
  makePublicMock,
  saveMock,
} = vi.hoisted(() => {
  const saveMock = vi.fn().mockResolvedValue(undefined)
  const makePublicMock = vi.fn().mockResolvedValue([{}])
  const deleteMock = vi.fn().mockResolvedValue([{}])
  const existsMock = vi.fn().mockResolvedValue([true])
  const getMetadataMock = vi.fn().mockResolvedValue([
    {
      cacheControl: 'public, max-age=3600',
      contentType: 'image/png',
      etag: '"etag-123"',
      size: 12,
    },
  ])
  const getSignedUrlMock = vi.fn().mockResolvedValue(['https://storage.googleapis.com/signed-url'])
  const createReadStreamMock = vi.fn(() => Readable.from([Buffer.from('hello-world!')]))

  const fileMock = vi.fn((key: string) => ({
    createReadStream: createReadStreamMock,
    delete: deleteMock,
    exists: existsMock,
    getMetadata: getMetadataMock,
    getSignedUrl: getSignedUrlMock,
    key,
    makePublic: makePublicMock,
    save: saveMock,
  }))

  const bucketMock = vi.fn((name?: string) => ({
    name: name || 'default-bucket',
    file: fileMock,
  }))

  return {
    bucketMock,
    deleteMock,
    existsMock,
    fileMock,
    getMetadataMock,
    getSignedUrlMock,
    makePublicMock,
    saveMock,
  }
})

vi.mock('firebase-admin/storage', () => ({
  getStorage: vi.fn(() => ({
    bucket: bucketMock,
  })),
}))

import {
  createFirebaseStorageAdapter,
  firebaseStorage,
  getSignedUploadUrl,
} from '../storage/index.js'

describe('Firebase Storage Adapter & Plugin', () => {
  const originalEnv = { ...process.env }
  const mockCollection = { slug: 'media', upload: true } as unknown as CollectionConfig
  const mockReq = { payload: { logger: { error: vi.fn(), info: vi.fn() } } } as unknown as PayloadRequest

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.FIREBASE_STORAGE_BUCKET
    delete process.env.FIREBASE_STORAGE_EMULATOR_HOST
    delete process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('uses FIREBASE_STORAGE_BUCKET env fallback and uploads buffers with metadata', async () => {
    process.env.FIREBASE_STORAGE_BUCKET = 'my-firebase-bucket.appspot.com'

    const adapterFactory = createFirebaseStorageAdapter({
      cacheControl: 'private, max-age=600',
      metadata: { source: 'payload' },
    })
    const adapter = adapterFactory({ collection: mockCollection, prefix: 'uploads' })

    expect(adapter.name).toBe('firebase-storage')

    await adapter.handleUpload({
      clientUploadContext: undefined,
      collection: mockCollection,
      data: { prefix: 'uploads/nested' },
      file: {
        buffer: Buffer.from('binary-image'),
        filename: 'avatar.png',
        filesize: 12,
        mimeType: 'image/png',
      },
      req: mockReq,
      storageFilePath: 'uploads/nested/avatar.png',
    })

    expect(bucketMock).toHaveBeenCalledWith('my-firebase-bucket.appspot.com')
    expect(fileMock).toHaveBeenCalledWith('uploads/nested/avatar.png')
    expect(saveMock).toHaveBeenCalledWith(Buffer.from('binary-image'), {
      metadata: {
        cacheControl: 'private, max-age=600',
        contentType: 'image/png',
        metadata: { source: 'payload' },
      },
      resumable: false,
    })
    expect(makePublicMock).not.toHaveBeenCalled()
  })

  it('throws if firebaseStorageDownloadTokens is passed on a private signed-URL bucket', async () => {
    const adapter = createFirebaseStorageAdapter({
      bucket: 'private-bucket',
      metadata: {
        firebaseStorageDownloadTokens: 'bad-token-123',
      },
    })({ collection: mockCollection })

    await expect(
      adapter.handleUpload({
        clientUploadContext: undefined,
        collection: mockCollection,
        data: {},
        file: {
          buffer: Buffer.from('abc'),
          filename: 'doc.pdf',
          filesize: 3,
          mimeType: 'application/pdf',
        },
        req: mockReq,
        storageFilePath: 'doc.pdf',
      }),
    ).rejects.toThrow(/firebaseStorageDownloadTokens/)

    expect(saveMock).not.toHaveBeenCalled()
  })

  it('strips firebaseStorageDownloadTokens when stripDownloadTokens is true', async () => {
    const adapter = createFirebaseStorageAdapter({
      bucket: 'private-bucket',
      metadata: {
        customKey: 'keep-me',
        firebaseStorageDownloadTokens: 'strip-me',
      },
      stripDownloadTokens: true,
    })({ collection: mockCollection })

    await adapter.handleUpload({
      clientUploadContext: undefined,
      collection: mockCollection,
      data: {},
      file: {
        buffer: Buffer.from('abc'),
        filename: 'doc.pdf',
        filesize: 3,
        mimeType: 'application/pdf',
      },
      req: mockReq,
      storageFilePath: 'doc.pdf',
    })

    expect(saveMock).toHaveBeenCalledWith(Buffer.from('abc'), {
      metadata: {
        contentType: 'application/pdf',
        metadata: { customKey: 'keep-me' },
      },
      resumable: false,
    })
  })

  it('skips makePublic by default for UBLA compatibility and calls makePublic only when useObjectAcl is true', async () => {
    const ublaAdapter = createFirebaseStorageAdapter({
      acl: 'publicRead',
      bucket: 'public-bucket',
      signedUrls: false,
    })({ collection: mockCollection, prefix: 'media' })

    await ublaAdapter.handleUpload({
      clientUploadContext: undefined,
      collection: mockCollection,
      data: {},
      file: {
        buffer: Buffer.from('img'),
        filename: 'hero image.png',
        filesize: 3,
        mimeType: 'image/png',
      },
      req: mockReq,
      storageFilePath: 'media/hero image.png',
    })

    expect(makePublicMock).not.toHaveBeenCalled()

    const url = await ublaAdapter.generateURL?.({
      collection: mockCollection,
      data: {},
      filename: 'hero image.png',
      prefix: 'media',
    })
    expect(url).toBe('https://storage.googleapis.com/public-bucket/media/hero%20image.png')

    const legacyAclAdapter = createFirebaseStorageAdapter({
      acl: 'publicRead',
      bucket: 'public-bucket',
      signedUrls: false,
      useObjectAcl: true,
    })({ collection: mockCollection, prefix: 'media' })

    await legacyAclAdapter.handleUpload({
      clientUploadContext: undefined,
      collection: mockCollection,
      data: {},
      file: {
        buffer: Buffer.from('img'),
        filename: 'hero image.png',
        filesize: 3,
        mimeType: 'image/png',
      },
      req: mockReq,
      storageFilePath: 'media/hero image.png',
    })

    expect(makePublicMock).toHaveBeenCalledTimes(1)
  })

  it('reads tempFilePath when file.buffer is empty and blocks path traversal', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'fb-storage-test-'))
    const tempFilePath = path.join(tempDir, 'upload.bin')
    await writeFile(tempFilePath, Buffer.from('from-temp-file'))

    try {
      const adapter = createFirebaseStorageAdapter({ bucket: 'b1' })({
        collection: mockCollection,
        prefix: 'media',
      })

      await adapter.handleUpload({
        clientUploadContext: undefined,
        collection: mockCollection,
        data: {},
        file: {
          buffer: Buffer.alloc(0),
          filename: 'temp.bin',
          filesize: 14,
          mimeType: 'application/octet-stream',
          tempFilePath,
        },
        req: mockReq,
        storageFilePath: 'media/temp.bin',
      })

      expect(saveMock).toHaveBeenCalledWith(
        Buffer.from('from-temp-file'),
        expect.objectContaining({ resumable: false }),
      )

      const traversalRes = await adapter.staticHandler(mockReq, {
        params: { collection: 'media', filename: '../../etc/passwd' },
      })
      expect(traversalRes.status).toBe(400)
    } finally {
      await rm(tempDir, { force: true, recursive: true })
    }
  })

  it('ignores untrusted doc.metadata fields during handleUpload', async () => {
    const adapter = createFirebaseStorageAdapter({
      bucket: 'private-bucket',
      metadata: { source: 'trusted-config' },
    })({ collection: mockCollection })

    await adapter.handleUpload({
      clientUploadContext: undefined,
      collection: mockCollection,
      data: {
        metadata: {
          firebaseStorageDownloadTokens: 'attacker-token',
          injected: 'untrusted',
        },
      },
      file: {
        buffer: Buffer.from('abc'),
        filename: 'doc.pdf',
        filesize: 3,
        mimeType: 'application/pdf',
      },
      req: mockReq,
      storageFilePath: 'doc.pdf',
    })

    expect(saveMock).toHaveBeenCalledWith(Buffer.from('abc'), {
      metadata: {
        contentType: 'application/pdf',
        metadata: { source: 'trusted-config' },
      },
      resumable: false,
    })
  })

  it('generates CDN URLs only on publicRead buckets and V4 read signed URLs on private buckets', async () => {
    const publicCdnAdapter = createFirebaseStorageAdapter({
      acl: 'publicRead',
      bucket: 'b1',
      cdnUrl: 'https://cdn.example.com/',
      signedUrls: false,
    })({ collection: mockCollection })

    const cdnUrl = await publicCdnAdapter.generateURL?.({
      collection: mockCollection,
      data: {},
      filename: 'cat.webp',
      prefix: 'avatars',
    })
    expect(cdnUrl).toBe('https://cdn.example.com/avatars/cat.webp')

    // Private bucket with cdnUrl must NOT bypass signedUrls
    const privateCdnAdapter = createFirebaseStorageAdapter({
      acl: 'private',
      bucket: 'b1',
      cdnUrl: 'https://cdn.example.com/',
    })({ collection: mockCollection })
    const privateUrl = await privateCdnAdapter.generateURL?.({
      collection: mockCollection,
      data: {},
      filename: 'cat.webp',
      prefix: 'avatars',
    })
    expect(privateUrl).toBe('https://storage.googleapis.com/signed-url')

    process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199'
    getSignedUrlMock.mockRejectedValueOnce(new Error('No signing key in emulator'))
    const emulatorAdapter = createFirebaseStorageAdapter({ bucket: 'emu-bucket' })({
      collection: mockCollection,
    })
    const emulatorUrl = await emulatorAdapter.generateURL?.({
      collection: mockCollection,
      data: {},
      filename: 'cat.webp',
      prefix: 'avatars',
    })
    expect(emulatorUrl).toBe(
      'http://127.0.0.1:9199/v0/b/emu-bucket/o/avatars%2Fcat.webp?alt=media',
    )
    delete process.env.FIREBASE_STORAGE_EMULATOR_HOST

    const signedAdapter = createFirebaseStorageAdapter({
      bucket: 'b1',
      signedUrlExpiresInSeconds: 120,
    })({ collection: mockCollection })

    const signedUrl = await signedAdapter.generateURL?.({
      collection: mockCollection,
      data: {},
      filename: 'cat.webp',
      prefix: 'avatars',
    })
    expect(signedUrl).toBe('https://storage.googleapis.com/signed-url')
    expect(getSignedUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'read',
        version: 'v4',
      }),
    )
  })

  it('deletes objects with ignoreNotFound: true', async () => {
    const adapter = createFirebaseStorageAdapter({ bucket: 'b1' })({
      collection: mockCollection,
    })

    await adapter.handleDelete({
      collection: mockCollection,
      doc: { id: '1', filename: 'old.png' } as never,
      filename: 'old.png',
      req: mockReq,
      storageFilePath: 'media/old.png',
    })

    expect(fileMock).toHaveBeenCalledWith('media/old.png')
    expect(deleteMock).toHaveBeenCalledWith({ ignoreNotFound: true })
  })

  it('handles 404, 304 ETag caching, streaming, and signed redirects in staticHandler', async () => {
    const adapter = createFirebaseStorageAdapter({ bucket: 'b1' })({
      collection: mockCollection,
      prefix: 'media',
    })

    getMetadataMock.mockRejectedValueOnce({ code: 404 })
    const notFoundRes = await adapter.staticHandler(mockReq, {
      params: { collection: 'media', filename: 'missing.png' },
    })
    expect(notFoundRes.status).toBe(404)

    const notModifiedReq = {
      headers: new Headers({ 'if-none-match': '"other", W/"etag-123"' }),
    } as unknown as PayloadRequest
    const notModifiedRes = await adapter.staticHandler(notModifiedReq, {
      params: { collection: 'media', filename: 'photo.png' },
    })
    expect(notModifiedRes.status).toBe(304)

    const streamReq = { headers: new Headers() } as unknown as PayloadRequest
    const streamRes = await adapter.staticHandler(streamReq, {
      params: { collection: 'media', filename: 'photo.png' },
    })
    expect(streamRes.status).toBe(200)
    expect(streamRes.headers.get('Content-Type')).toBe('image/png')
    expect(streamRes.headers.get('Content-Length')).toBe('12')
    expect(streamRes.headers.get('ETag')).toBe('"etag-123"')
    expect(streamRes.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(await streamRes.text()).toBe('hello-world!')

    const redirectAdapter = createFirebaseStorageAdapter({
      bucket: 'b1',
      redirectSignedUrls: true,
    })({ collection: mockCollection, prefix: 'media' })
    existsMock.mockResolvedValueOnce([false])
    const redirectNotFoundRes = await redirectAdapter.staticHandler(streamReq, {
      params: { collection: 'media', filename: 'missing.png' },
    })
    expect(redirectNotFoundRes.status).toBe(404)

    const redirectRes = await redirectAdapter.staticHandler(streamReq, {
      params: { collection: 'media', filename: 'photo.png' },
    })
    expect(redirectRes.status).toBe(302)
    expect(redirectRes.headers.get('Location')).toBe('https://storage.googleapis.com/signed-url')
  })

  it('wraps cloudStoragePlugin via firebaseStorage and respects enabled: false', () => {
    const baseConfig: Config = {
      collections: [
        { slug: 'media', fields: [], upload: true },
        { slug: 'docs', fields: [], upload: true },
      ],
      secret: 'test-secret',
    } as unknown as Config

    const enabledConfig = firebaseStorage({
      bucket: 'my-bucket',
      collections: {
        docs: { prefix: 'documents' },
        media: true,
      },
    })(baseConfig) as Config

    const mediaCol = enabledConfig.collections?.find((c) => c.slug === 'media')
    const docsCol = enabledConfig.collections?.find((c) => c.slug === 'docs')
    expect((mediaCol?.upload as { adapter?: string })?.adapter).toBe('firebase-storage')
    expect((docsCol?.upload as { adapter?: string })?.adapter).toBe('firebase-storage')

    const disabledConfig = firebaseStorage({
      bucket: 'my-bucket',
      collections: { media: true },
      enabled: false,
    })(baseConfig) as Config

    const disabledMediaCol = disabledConfig.collections?.find((c) => c.slug === 'media')
    expect(disabledMediaCol?.upload).toBe(true)
  })

  it('generates V4 write signed upload URLs via getSignedUploadUrl', async () => {
    getSignedUrlMock.mockResolvedValueOnce(['https://storage.googleapis.com/upload-signed'])
    const url = await getSignedUploadUrl({
      bucket: 'upload-bucket',
      contentType: 'image/jpeg',
      expiresInSeconds: 300,
      key: '/uploads/photo.jpg',
    })

    expect(url).toBe('https://storage.googleapis.com/upload-signed')
    expect(bucketMock).toHaveBeenCalledWith('upload-bucket')
    expect(fileMock).toHaveBeenCalledWith('uploads/photo.jpg')
    expect(getSignedUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'write',
        contentType: 'image/jpeg',
        version: 'v4',
      }),
    )

    await expect(
      getSignedUploadUrl({
        bucket: 'upload-bucket',
        key: '../../etc/passwd',
      }),
    ).rejects.toThrow(/path traversal/i)
  })
})
