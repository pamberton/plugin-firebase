import type {
  Adapter,
  CollectionOptions,
  GeneratedAdapter,
  PluginOptions,
} from '@payloadcms/plugin-cloud-storage/types'
import type { App } from 'firebase-admin/app'
import type { Plugin, UploadCollectionSlug } from 'payload'

import { cloudStoragePlugin } from '@payloadcms/plugin-cloud-storage'
import { getStorage } from 'firebase-admin/storage'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

import '../lib/firebase-admin.js'
import { resolveFirebaseEnv } from '../apphosting/env.js'

export interface FirebaseStorageAdapterOptions {
  /**
   * Access control for uploaded objects.
   * @default 'private'
   */
  acl?: 'private' | 'publicRead'
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * Firebase Storage bucket name.
   * Defaults to `process.env.FIREBASE_STORAGE_BUCKET || process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`.
   */
  bucket?: string
  /**
   * Cache-Control header stored on uploaded objects and returned by staticHandler.
   */
  cacheControl?: string
  /**
   * Optional CDN base URL used by `generateURL` (e.g. `https://cdn.example.com`).
   */
  cdnUrl?: string
  /**
   * Disallow `firebaseStorageDownloadTokens` metadata on uploaded objects.
   * Defaults to `true` when `acl !== 'publicRead'` or `signedUrls` is enabled.
   */
  disallowDownloadTokens?: boolean
  /**
   * Custom object metadata attached to uploaded files.
   */
  metadata?: Record<string, string>
  /**
   * When `true` and `signedUrls` is enabled, `staticHandler` responds with a 302 redirect
   * to a V4 signed URL instead of streaming bytes through the server.
   * @default false
   */
  redirectSignedUrls?: boolean
  /**
   * Expiration duration in seconds for V4 signed URLs.
   * @default 3600
   */
  signedUrlExpiresInSeconds?: number
  /**
   * Whether `generateURL` should return V4 signed URLs.
   * Defaults to `true` when `acl !== 'publicRead'`.
   */
  signedUrls?: boolean
  /**
   * When `true` and `disallowDownloadTokens` is enabled, strips `firebaseStorageDownloadTokens`
   * instead of throwing an error.
   * @default false
   */
  stripDownloadTokens?: boolean
  /**
   * When `true` and `acl === 'publicRead'`, calls `storageFile.makePublic()`.
   * Disabled by default for Uniform Bucket-Level Access (UBLA) compatibility, where
   * object ACL updates fail with HTTP 400.
   * @default false
   */
  useObjectAcl?: boolean
}

export interface FirebaseStoragePluginOptions
  extends FirebaseStorageAdapterOptions,
    Pick<PluginOptions, 'alwaysInsertFields' | 'enabled' | 'useCompositePrefixes'> {
  /**
   * Upload collections enabled for Firebase Storage.
   */
  collections: Partial<Record<UploadCollectionSlug, boolean | Omit<CollectionOptions, 'adapter'>>>
}

export interface SignedUploadUrlOptions {
  /**
   * Optional Firebase Admin App instance.
   */
  app?: App
  /**
   * Target bucket name. Falls back to environment configuration or default bucket.
   */
  bucket?: string
  /**
   * Expected Content-Type header for the PUT upload request.
   */
  contentType?: string
  /**
   * Expiration duration in seconds for the V4 write signed URL.
   * @default 900
   */
  expiresInSeconds?: number
  /**
   * Destination object key in the bucket.
   */
  key: string
}

function resolveBucketName(explicitBucket?: string): string | undefined {
  return explicitBucket || resolveFirebaseEnv().storageBucket || undefined
}

function resolveEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === 'true' || value === '1') {
    return true
  }
  if (value === 'false' || value === '0') {
    return false
  }
  return undefined
}

function encodeObjectKey(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function assertSafeKeyPart(value: string, label: string): void {
  if (value.includes('\0')) {
    throw new Error(`Invalid ${label}: null bytes are not permitted.`)
  }
  const normalized = value.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Invalid ${label}: path traversal ("..") is not permitted.`)
  }
}

function buildEmulatorDownloadUrl(bucketName: string, key: string): null | string {
  const emulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST
  if (!emulatorHost) {
    return null
  }
  const baseUrl = emulatorHost.startsWith('http') ? emulatorHost : `http://${emulatorHost}`
  return `${baseUrl.replace(/\/$/, '')}/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(key)}?alt=media`
}

function readHeader(
  headers: Headers | Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined
  }
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined
  }
  const record = headers as Record<string, unknown>
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower && typeof value === 'string') {
      return value
    }
  }
  return undefined
}

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false
  }
  const code = (err as { code?: unknown }).code
  return code === 404 || code === '404'
}

function formatHttpEtag(etag: string): string {
  if (etag.startsWith('"') || etag.startsWith('W/"')) {
    return etag
  }
  return `"${etag}"`
}

function stripEtagQuotesAndWeak(tag: string): string {
  const trimmed = tag.trim()
  const withoutWeak = trimmed.startsWith('W/') ? trimmed.slice(2).trim() : trimmed
  return withoutWeak.replace(/^"(.*)"$/, '$1')
}

function matchesIfNoneMatch(ifNoneMatch: string, etag: string): boolean {
  const trimmed = ifNoneMatch.trim()
  if (trimmed === '*') {
    return true
  }
  const target = stripEtagQuotesAndWeak(etag)
  return trimmed
    .split(',')
    .some((candidate) => stripEtagQuotesAndWeak(candidate) === target)
}

/**
 * Generates a V4 signed URL permitting direct client `PUT` uploads to Firebase Storage.
 */
export async function getSignedUploadUrl(options: SignedUploadUrlOptions): Promise<string> {
  assertSafeKeyPart(options.key, 'key')
  const bucket = getStorage(options.app).bucket(resolveBucketName(options.bucket))
  const file = bucket.file(options.key.replace(/^\/+/, ''))
  const expiresInSeconds = options.expiresInSeconds ?? 900
  const [signedUrl] = await file.getSignedUrl({
    action: 'write',
    ...(options.contentType ? { contentType: options.contentType } : {}),
    expires: Date.now() + expiresInSeconds * 1000,
    version: 'v4',
  })
  return signedUrl
}

/**
 * Creates a `@payloadcms/plugin-cloud-storage` adapter backed by Firebase Admin Cloud Storage.
 */
export function createFirebaseStorageAdapter(
  options: FirebaseStorageAdapterOptions = {},
): Adapter {
  const envAcl =
    process.env.FIREBASE_STORAGE_ACL === 'publicRead' || process.env.FIREBASE_STORAGE_ACL === 'private'
      ? process.env.FIREBASE_STORAGE_ACL
      : undefined
  const acl = options.acl ?? envAcl ?? 'private'
  const envSignedUrls = resolveEnvBoolean(process.env.FIREBASE_STORAGE_SIGNED_URLS)
  const signedUrls = options.signedUrls ?? envSignedUrls ?? acl !== 'publicRead'
  const cacheControl = options.cacheControl ?? process.env.FIREBASE_STORAGE_CACHE_CONTROL
  const cdnUrl = options.cdnUrl ?? process.env.FIREBASE_STORAGE_CDN_URL
  const disallowDownloadTokens =
    options.disallowDownloadTokens ?? (acl !== 'publicRead' || signedUrls)
  const signedUrlExpiresInSeconds = options.signedUrlExpiresInSeconds ?? 3600

  const getBucket = () => getStorage(options.app).bucket(resolveBucketName(options.bucket))

  return ({ prefix: collectionPrefix }): GeneratedAdapter => {
    const resolveObjectKey = (
      filename: string,
      explicitPrefix?: string,
      storageFilePath?: string,
    ): string => {
      assertSafeKeyPart(filename, 'filename')
      if (explicitPrefix) {
        assertSafeKeyPart(explicitPrefix, 'prefix')
      }
      if (storageFilePath) {
        assertSafeKeyPart(storageFilePath, 'storageFilePath')
        return storageFilePath.replace(/^\/+/, '')
      }
      const effectivePrefix = explicitPrefix ?? collectionPrefix ?? ''
      if (effectivePrefix) {
        assertSafeKeyPart(effectivePrefix, 'prefix')
      }
      return effectivePrefix ? path.posix.join(effectivePrefix, filename) : filename
    }

    return {
      name: 'firebase-storage',

      generateURL: async ({ filename, prefix: docPrefix }) => {
        const key = resolveObjectKey(filename, docPrefix)
        const encodedKey = encodeObjectKey(key)

        const bucket = getBucket()
        if (acl === 'publicRead' && !signedUrls) {
          if (cdnUrl) {
            return `${cdnUrl.replace(/\/$/, '')}/${encodedKey}`
          }
          const emulatorUrl = buildEmulatorDownloadUrl(bucket.name, key)
          return emulatorUrl ?? `https://storage.googleapis.com/${bucket.name}/${encodedKey}`
        }

        try {
          const [signedUrl] = await bucket.file(key).getSignedUrl({
            action: 'read',
            expires: Date.now() + signedUrlExpiresInSeconds * 1000,
            version: 'v4',
          })
          return signedUrl
        } catch (err) {
          const emulatorUrl = buildEmulatorDownloadUrl(bucket.name, key)
          if (emulatorUrl) {
            return emulatorUrl
          }
          throw err
        }
      },

      handleDelete: async ({ doc, filename, storageFilePath }) => {
        const key = resolveObjectKey(filename, doc?.prefix, storageFilePath)
        await getBucket().file(key).delete({ ignoreNotFound: true })
      },

      handleUpload: async ({ data, file, storageFilePath }) => {
        const docPrefix =
          typeof (data as { prefix?: unknown } | undefined)?.prefix === 'string'
            ? (data as { prefix: string }).prefix
            : undefined
        const key = resolveObjectKey(file.filename, docPrefix, storageFilePath)

        const customMetadata: Record<string, string> = {
          ...(options.metadata ?? {}),
        }

        const downloadTokenKeys = Object.keys(customMetadata).filter(
          (metaKey) => metaKey.toLowerCase() === 'firebasestoragedownloadtokens',
        )

        if (disallowDownloadTokens && downloadTokenKeys.length > 0) {
          if (options.stripDownloadTokens) {
            for (const tokenKey of downloadTokenKeys) {
              delete customMetadata[tokenKey]
            }
          } else {
            throw new Error(
              'firebaseStorageDownloadTokens must not be set on private or signed-URL Firebase Storage buckets.',
            )
          }
        }

        const buffer =
          file.buffer && file.buffer.byteLength > 0
            ? file.buffer
            : file.tempFilePath
              ? await readFile(file.tempFilePath)
              : file.buffer
        if (!buffer) {
          throw new Error(`Missing file buffer for upload "${file.filename}".`)
        }

        const storageFile = getBucket().file(key)
        await storageFile.save(buffer, {
          metadata: {
            ...(cacheControl ? { cacheControl } : {}),
            contentType: file.mimeType,
            ...(Object.keys(customMetadata).length > 0 ? { metadata: customMetadata } : {}),
          },
          resumable: false,
        })

        if (acl === 'publicRead' && options.useObjectAcl) {
          await storageFile.makePublic()
        }
      },

      staticHandler: async (req, { doc, headers: customHeaders, params }) => {
        const docRecord = doc as { _objectKey?: string; prefix?: string } | undefined
        const basePrefix = params.prefix ?? docRecord?.prefix ?? collectionPrefix ?? ''
        const folder =
          docRecord?._objectKey && !basePrefix.endsWith(docRecord._objectKey)
            ? basePrefix
              ? path.posix.join(basePrefix, docRecord._objectKey)
              : docRecord._objectKey
            : basePrefix
        let key: string
        try {
          key = resolveObjectKey(params.filename, folder)
        } catch {
          return new Response(null, { status: 400, statusText: 'Bad Request' })
        }
        const bucket = getBucket()
        const storageFile = bucket.file(key)

        try {
          if (options.redirectSignedUrls && signedUrls) {
            const [exists] = await storageFile.exists()
            if (!exists) {
              return new Response(null, { status: 404, statusText: 'Not Found' })
            }

            let redirectUrl: string
            try {
              const [signedUrl] = await storageFile.getSignedUrl({
                action: 'read',
                expires: Date.now() + signedUrlExpiresInSeconds * 1000,
                version: 'v4',
              })
              redirectUrl = signedUrl
            } catch (err) {
              const emulatorUrl = buildEmulatorDownloadUrl(bucket.name, key)
              if (!emulatorUrl) {
                throw err
              }
              redirectUrl = emulatorUrl
            }
            return new Response(null, {
              headers: { Location: redirectUrl },
              status: 302,
            })
          }

          const [fileMetadata] = await storageFile.getMetadata()
          const formattedEtag = fileMetadata?.etag ? formatHttpEtag(fileMetadata.etag) : undefined
          const ifNoneMatch = readHeader(req?.headers, 'if-none-match')
          if (ifNoneMatch && formattedEtag && matchesIfNoneMatch(ifNoneMatch, formattedEtag)) {
            return new Response(null, { status: 304 })
          }

          const responseHeaders = new Headers(customHeaders)
          if (fileMetadata?.contentType) {
            responseHeaders.set('Content-Type', fileMetadata.contentType)
          } else if (!responseHeaders.has('Content-Type')) {
            responseHeaders.set('Content-Type', 'application/octet-stream')
          }

          if (fileMetadata?.size !== undefined && fileMetadata?.size !== null) {
            responseHeaders.set('Content-Length', String(fileMetadata.size))
          }
          if (formattedEtag) {
            responseHeaders.set('ETag', formattedEtag)
          }
          const resolvedCacheControl = fileMetadata?.cacheControl || cacheControl
          if (resolvedCacheControl) {
            responseHeaders.set('Cache-Control', resolvedCacheControl)
          }

          const nodeStream = storageFile.createReadStream()
          const bodyStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>

          return new Response(bodyStream, {
            headers: responseHeaders,
            status: 200,
          })
        } catch (err) {
          if (isNotFoundError(err)) {
            return new Response(null, { status: 404, statusText: 'Not Found' })
          }
          throw err
        }
      },
    }
  }
}

/**
 * Payload plugin that configures `@payloadcms/plugin-cloud-storage` with the Firebase Storage adapter.
 */
export function firebaseStorage(options: FirebaseStoragePluginOptions): Plugin {
  const {
    alwaysInsertFields,
    collections,
    enabled,
    useCompositePrefixes,
    ...adapterOptions
  } = options

  const adapter = createFirebaseStorageAdapter(adapterOptions)
  const mappedCollections: PluginOptions['collections'] = {}

  for (const [slug, collectionConfig] of Object.entries(collections)) {
    if (!collectionConfig) {
      continue
    }
    const collectionSlug: UploadCollectionSlug = slug
    if (collectionConfig === true) {
      mappedCollections[collectionSlug] = { adapter }
    } else {
      mappedCollections[collectionSlug] = {
        ...collectionConfig,
        adapter,
      }
    }
  }

  return cloudStoragePlugin({
    alwaysInsertFields,
    collections: mappedCollections,
    enabled,
    useCompositePrefixes,
  })
}
