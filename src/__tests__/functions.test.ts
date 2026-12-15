import type { PayloadRequest } from 'payload'

import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { bucketMock, downloadMock, fileMock, makePublicMock, moveMock, saveMock } = vi.hoisted(
  () => {
    const downloadMock = vi.fn()
    const saveMock = vi.fn().mockResolvedValue(undefined)
    const makePublicMock = vi.fn().mockResolvedValue([{}])
    const moveMock = vi.fn().mockResolvedValue([{}])

    const fileMock = vi.fn((name: string) => ({
      name,
      download: downloadMock,
      makePublic: makePublicMock,
      move: moveMock,
      save: saveMock,
    }))

    const bucketMock = vi.fn((name?: string) => ({
      name: name || 'default-bucket',
      file: fileMock,
    }))

    return { bucketMock, downloadMock, fileMock, makePublicMock, moveMock, saveMock }
  },
)

vi.mock('firebase-admin/storage', () => ({
  getStorage: vi.fn(() => ({
    bucket: bucketMock,
  })),
}))

import {
  createCloudVisionModerator,
  createImageResizeProcessor,
  createMediaCallbackEndpoint,
  createMediaModerationProcessor,
  createUploadProcessingHook,
  signMediaWebhookPayload,
  verifyMediaWebhookSignature,
} from '../functions/index.js'

describe('Gen 2 Image Resize, Moderation, and Webhook Kit', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  describe('createImageResizeProcessor (with real sharp)', () => {
    it('resizes a real PNG image into WebP and JPEG variants without download tokens and sends signed callback', async () => {
      const samplePng = await sharp({
        create: {
          background: { alpha: 1, b: 64, g: 128, r: 255 },
          channels: 4,
          height: 80,
          width: 120,
        },
      })
        .png()
        .toBuffer()

      downloadMock.mockResolvedValueOnce([samplePng])
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))

      const processor = createImageResizeProcessor({
        callbackUrl: 'https://payload.example.com/api/media-callback',
        fetchImpl: fetchMock as unknown as typeof fetch,
        outputPrefix: 'resized',
        variants: [
          { name: 'thumb', format: 'webp', height: 40, quality: 80, width: 60 },
          { name: 'preview', format: 'jpeg', quality: 85, width: 90 },
        ],
        webhookSecret: 'webhook-secret-xyz',
      })

      const result = await processor({
        data: {
          name: 'uploads/hero.png',
          bucket: 'media-bucket',
          contentType: 'image/png',
        },
      })

      expect(result.skipped).toBe(false)
      expect(result.variants).toHaveLength(2)

      expect(saveMock).toHaveBeenCalledTimes(2)
      const [thumbBuffer, thumbSaveOpts] = saveMock.mock.calls[0] as [
        Buffer,
        { metadata: { contentType: string; metadata: Record<string, string> }; resumable: boolean },
      ]
      const [previewBuffer, previewSaveOpts] = saveMock.mock.calls[1] as [
        Buffer,
        { metadata: { contentType: string; metadata: Record<string, string> }; resumable: boolean },
      ]

      const thumbMeta = await sharp(thumbBuffer).metadata()
      expect(thumbMeta.format).toBe('webp')
      expect(thumbMeta.width).toBe(60)
      expect(thumbMeta.height).toBe(40)

      const previewMeta = await sharp(previewBuffer).metadata()
      expect(previewMeta.format).toBe('jpeg')
      expect(previewMeta.width).toBe(90)

      expect(fileMock).toHaveBeenCalledWith('resized/uploads/hero-thumb.webp')
      expect(fileMock).toHaveBeenCalledWith('resized/uploads/hero-preview.jpg')
      expect(thumbSaveOpts.metadata.metadata).toEqual({
        originalObject: 'uploads/hero.png',
        resized: 'true',
        variant: 'thumb',
      })
      expect(thumbSaveOpts.metadata.metadata.firebaseStorageDownloadTokens).toBeUndefined()
      expect(previewSaveOpts.metadata.contentType).toBe('image/jpeg')
      expect(makePublicMock).not.toHaveBeenCalled()

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(calledUrl).toBe('https://payload.example.com/api/media-callback')
      const reqHeaders = init.headers as Record<string, string>
      const sigHeader = reqHeaders['X-Firebase-Signature']
      const tsHeader = reqHeaders['X-Firebase-Timestamp']
      expect(tsHeader).toMatch(/^\d+$/)
      expect(
        verifyMediaWebhookSignature(init.body as string, sigHeader, 'webhook-secret-xyz', {
          maxAgeSeconds: 300,
          timestamp: tsHeader,
        }),
      ).toBe(true)
    })

    it('prevents infinite loops by skipping non-images, resized metadata, outputPrefix, and skipPrefixes', async () => {
      const processor = createImageResizeProcessor({
        outputPrefix: 'resized/',
        skipPrefixes: ['quarantine/'],
        variants: [{ name: 'thumb', format: 'webp', width: 50 }],
      })

      const nonImage = await processor({
        data: { name: 'file.pdf', bucket: 'b', contentType: 'application/pdf' },
      })
      expect(nonImage).toMatchObject({ reason: 'non-image', skipped: true })

      const alreadyResized = await processor({
        data: {
          name: 'photo.webp',
          bucket: 'b',
          contentType: 'image/webp',
          metadata: { resized: 'true' },
        },
      })
      expect(alreadyResized).toMatchObject({ reason: 'already-resized', skipped: true })

      const inOutputPrefix = await processor({
        data: { name: 'resized/photo-thumb.webp', bucket: 'b', contentType: 'image/webp' },
      })
      expect(inOutputPrefix).toMatchObject({ reason: 'output-prefix', skipped: true })

      const inSkipPrefix = await processor({
        data: { name: 'quarantine/bad.png', bucket: 'b', contentType: 'image/png' },
      })
      expect(inSkipPrefix).toMatchObject({ reason: 'skip-prefix', skipped: true })

      expect(downloadMock).not.toHaveBeenCalled()
    })
  })

  describe('Cloud Vision Moderation & Quarantine', () => {
    it('calls Cloud Vision SAFE_SEARCH_DETECTION with GCP Bearer token', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            responses: [
              {
                safeSearchAnnotation: {
                  adult: 'VERY_UNLIKELY',
                  violence: 'UNLIKELY',
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )

      const moderator = createCloudVisionModerator({
        fetchImpl: fetchMock as unknown as typeof fetch,
        getAccessToken: () => Promise.resolve('gcp-token-123'),
      })

      const scores = await moderator({
        data: { name: 'uploads/pic.png', bucket: 'my-bucket', contentType: 'image/png' },
      })

      expect(scores).toEqual({ adult: 'VERY_UNLIKELY', violence: 'UNLIKELY' })
      expect(fetchMock).toHaveBeenCalledWith(
        'https://vision.googleapis.com/v1/images:annotate',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer gcp-token-123',
          }),
          method: 'POST',
        }),
      )
    })

    it('quarantines flagged uploads and sends signed callback', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))

      const processor = createMediaModerationProcessor({
        callbackUrl: 'https://payload.example.com/api/media-callback',
        fetchImpl: fetchMock as unknown as typeof fetch,
        moderator: () =>
          Promise.resolve({
            adult: 'LIKELY',
            violence: 'VERY_UNLIKELY',
          }),
        quarantinePrefix: 'quarantine/',
        rejectAtOrAbove: 'LIKELY',
        webhookSecret: 'mod-secret',
      })

      const flagged = await processor({
        data: { name: 'uploads/unsafe.png', bucket: 'my-bucket', contentType: 'image/png' },
      })

      expect(flagged.flagged).toBe(true)
      expect(flagged.status).toBe('flagged')
      expect(flagged.quarantinedKey).toBe('quarantine/uploads/unsafe.png')
      expect(moveMock).toHaveBeenCalledWith('quarantine/uploads/unsafe.png')
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Skips objects already inside quarantine/
      const skipped = await processor({
        data: {
          name: 'quarantine/uploads/unsafe.png',
          bucket: 'my-bucket',
          contentType: 'image/png',
        },
      })
      expect(skipped.skipped).toBe(true)
      expect(skipped.reason).toBe('quarantine-prefix')

      // Skips resized variants by default so resize + moderation can coexist on one bucket
      const skippedResized = await processor({
        data: {
          name: 'resized/uploads/pic-thumb.webp',
          bucket: 'my-bucket',
          contentType: 'image/webp',
          metadata: { resized: 'true' },
        },
      })
      expect(skippedResized.skipped).toBe(true)
      expect(skippedResized.reason).toBe('resized-variant')
    })
  })

  describe('Webhook Signing, Callback Endpoint, and Upload Hook', () => {
    it('signs and verifies HMAC-SHA256 webhook payloads', () => {
      const payload = JSON.stringify({ docId: '1', ok: true })
      const signature = signMediaWebhookPayload(payload, 'secret-1')

      expect(signature).toMatch(/^sha256=[a-f0-9]{64}$/)
      expect(verifyMediaWebhookSignature(payload, signature, 'secret-1')).toBe(true)
      expect(verifyMediaWebhookSignature(payload, signature, 'wrong-secret')).toBe(false)
      expect(verifyMediaWebhookSignature(`${payload} `, signature, 'secret-1')).toBe(false)
    })

    it('verifies callback requests and updates Payload document with skipMediaProcessing context', async () => {
      const updateMock = vi.fn().mockResolvedValue({ id: 'doc-99', status: 'updated' })
      const findMock = vi.fn().mockResolvedValue({ docs: [{ id: 'doc-99', filename: 'hero.png' }] })

      const endpoint = createMediaCallbackEndpoint({
        collection: 'media' as never,
        secret: 'endpoint-secret',
      })

      const body = JSON.stringify({
        originalName: 'uploads/hero.png',
        variants: [
          {
            name: 'thumb',
            contentType: 'image/webp',
            format: 'webp',
            key: 'resized/uploads/hero-thumb.webp',
            size: 512,
          },
        ],
      })
      const sig = signMediaWebhookPayload(body, 'endpoint-secret')

      const badRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': 'sha256=deadbeef',
          'x-firebase-timestamp': String(Math.floor(Date.now() / 1000)),
        }),
        payload: { find: findMock, update: updateMock },
        text: () => Promise.resolve(body),
      } as unknown as PayloadRequest)
      expect(badRes.status).toBe(401)

      const nowTs = String(Math.floor(Date.now() / 1000))
      const signedWithTs = signMediaWebhookPayload(body, 'endpoint-secret', nowTs)

      // Missing timestamp is rejected
      const missingTsRes = await endpoint({
        headers: new Headers({ 'x-firebase-signature': sig }),
        payload: { find: findMock, update: updateMock },
        text: () => Promise.resolve(body),
      } as unknown as PayloadRequest)
      expect(missingTsRes.status).toBe(401)

      // Stale timestamp is rejected (replay protection)
      const staleTs = String(Math.floor(Date.now() / 1000) - 600)
      const staleSig = signMediaWebhookPayload(body, 'endpoint-secret', staleTs)
      const staleRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': staleSig,
          'x-firebase-timestamp': staleTs,
        }),
        payload: { find: findMock, update: updateMock },
        text: () => Promise.resolve(body),
      } as unknown as PayloadRequest)
      expect(staleRes.status).toBe(401)

      const okRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': signedWithTs,
          'x-firebase-timestamp': nowTs,
        }),
        payload: { find: findMock, update: updateMock },
        text: () => Promise.resolve(body),
      } as unknown as PayloadRequest)
      expect(okRes.status).toBe(200)
      expect(findMock).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'media',
          overrideAccess: true,
          where: {
            and: [{ filename: { equals: 'hero.png' } }, { prefix: { equals: 'uploads' } }],
          },
        }),
      )
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'doc-99',
          collection: 'media',
          context: { skipMediaProcessing: true },
          overrideAccess: true,
        }),
      )

      // Rejects non-allowlisted collection with 403
      const forbiddenBody = JSON.stringify({ collection: 'users', docId: 'u-1' })
      const forbiddenSig = signMediaWebhookPayload(forbiddenBody, 'endpoint-secret', nowTs)
      const forbiddenRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': forbiddenSig,
          'x-firebase-timestamp': nowTs,
        }),
        payload: { findByID: vi.fn(), update: updateMock },
        text: () => Promise.resolve(forbiddenBody),
      } as unknown as PayloadRequest)
      expect(forbiddenRes.status).toBe(403)

      // Uses disableErrors: true on findByID and returns 404 when doc is missing
      const findByIDMock = vi.fn().mockResolvedValue(null)
      const missingBody = JSON.stringify({ docId: 'missing-1' })
      const missingSig = signMediaWebhookPayload(missingBody, 'endpoint-secret', nowTs)
      const missingRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': missingSig,
          'x-firebase-timestamp': nowTs,
        }),
        payload: { findByID: findByIDMock, update: updateMock },
        text: () => Promise.resolve(missingBody),
      } as unknown as PayloadRequest)
      expect(missingRes.status).toBe(404)
      expect(findByIDMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'missing-1',
          collection: 'media',
          disableErrors: true,
        }),
      )

      // Returns 409 when filename lookup matches multiple ambiguous documents without prefix match
      const ambiguousFindMock = vi.fn().mockResolvedValue({
        docs: [
          { id: 'doc-a', filename: 'logo.png' },
          { id: 'doc-b', filename: 'logo.png' },
        ],
      })
      const ambiguousBody = JSON.stringify({ filename: 'logo.png' })
      const ambiguousSig = signMediaWebhookPayload(ambiguousBody, 'endpoint-secret', nowTs)
      const ambiguousRes = await endpoint({
        headers: new Headers({
          'x-firebase-signature': ambiguousSig,
          'x-firebase-timestamp': nowTs,
        }),
        payload: { find: ambiguousFindMock, update: updateMock },
        text: () => Promise.resolve(ambiguousBody),
      } as unknown as PayloadRequest)
      expect(ambiguousRes.status).toBe(409)
    })

    it('includes payloadDocId/payloadCollection metadata in callbacks and supports ADC in Cloud Vision moderator', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: 'metadata-token' }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              responses: [{ safeSearchAnnotation: { adult: 'VERY_UNLIKELY' } }],
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))

      const modProcessor = createMediaModerationProcessor({
        callbackUrl: 'https://payload.example.com/api/firebase/media-callback',
        fetchImpl: fetchMock as unknown as typeof fetch,
        webhookSecret: 'sec-1',
      })

      await modProcessor({
        data: {
          name: 'uploads/img.png',
          bucket: 'b1',
          contentType: 'image/png',
          metadata: {
            payloadCollection: 'assets',
            payloadDocId: 'asset-42',
          },
        },
      })

      const callbackCall = fetchMock.mock.calls[2] as [string, RequestInit]
      expect(JSON.parse(callbackCall[1].body as string)).toMatchObject({
        collection: 'assets',
        docId: 'asset-42',
        originalName: 'uploads/img.png',
      })
    })

    it('skips createUploadProcessingHook when context.skipMediaProcessing is true', async () => {
      const enqueueTaskMock = vi.fn()
      const hook = createUploadProcessingHook({
        enqueueTask: enqueueTaskMock,
      })

      const doc = { id: 'doc-1', filename: 'photo.png', mimeType: 'image/png' }
      await hook({
        collection: { slug: 'media' } as never,
        context: { skipMediaProcessing: true },
        data: doc,
        doc,
        operation: 'update',
        previousDoc: doc,
        req: {} as PayloadRequest,
      })
      expect(enqueueTaskMock).not.toHaveBeenCalled()

      await hook({
        collection: { slug: 'media' } as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: doc,
        req: {} as PayloadRequest,
      })
      expect(enqueueTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'media',
          docId: 'doc-1',
          filename: 'photo.png',
          operation: 'create',
        }),
      )
    })
  })
})
