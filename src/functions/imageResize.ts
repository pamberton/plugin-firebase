import type { App } from 'firebase-admin/app'
import type SharpFactory from 'sharp'

import { getStorage } from 'firebase-admin/storage'
import path from 'node:path'

import '../lib/firebase-admin.js'
import { postSignedMediaWebhook } from './webhook.js'

export interface StorageObjectMetadata {
  bucket: string
  contentType?: string
  metadata?: Record<string, string>
  name?: string
  size?: number | string
}

export interface StorageObjectFinalizedEvent {
  data: StorageObjectMetadata
  id?: string
  time?: string
  type?: string
}

export interface ImageVariant {
  fit?: 'contain' | 'cover' | 'fill' | 'inside' | 'outside'
  format?: 'avif' | 'jpeg' | 'png' | 'webp'
  height?: number
  name: string
  quality?: number
  width?: number
}

export interface ImageResizeProcessorOptions {
  /**
   * Optional Firebase Admin App instance.
   */
  app?: App
  /**
   * Optional Payload webhook URL notified via signed POST after variants are written.
   */
  callbackUrl?: string
  /**
   * Optional fetch implementation for webhook callbacks.
   */
  fetchImpl?: typeof fetch
  /**
   * Optional prefix folder where resized variants are written (automatically skipped to prevent loops).
   */
  outputPrefix?: string
  /**
   * When `true` (the default), ensures `firebaseStorageDownloadTokens` is never written to resized objects.
   * @default true
   */
  private?: boolean
  /**
   * Optional `sharp` implementation override (otherwise dynamically imported on demand).
   */
  sharpImpl?: typeof SharpFactory
  /**
   * Additional object prefixes that should be skipped to prevent recursive triggers.
   */
  skipPrefixes?: string[]
  /**
   * When `true` and `private` is `false`, calls `saveFile.makePublic()` on each resized variant.
   * Disabled by default for Uniform Bucket-Level Access (UBLA) compatibility.
   * @default false
   */
  useObjectAcl?: boolean
  /**
   * Target image variants to generate with `sharp`.
   */
  variants: ImageVariant[]
  /**
   * Shared HMAC-SHA256 secret used to sign `callbackUrl` requests.
   */
  webhookSecret?: string
}

export interface ImageResizeVariantResult {
  contentType: string
  format: string
  height?: number
  key: string
  name: string
  size: number
  width?: number
}

export interface ImageResizeResult {
  bucket: string
  originalName: string
  reason?: string
  skipped: boolean
  variants: ImageResizeVariantResult[]
}

function matchesPrefix(objectName: string, prefix: string): boolean {
  const clean = prefix.replace(/^\/+|\/+$/g, '')
  if (!clean) {
    return false
  }
  return objectName === clean || objectName.startsWith(`${clean}/`)
}

function inferFormatFromContentType(contentType?: string): 'avif' | 'jpeg' | 'png' | 'webp' {
  const normalized = contentType?.toLowerCase() ?? ''
  if (normalized.includes('png')) {
    return 'png'
  }
  if (normalized.includes('avif')) {
    return 'avif'
  }
  if (normalized.includes('jpeg') || normalized.includes('jpg')) {
    return 'jpeg'
  }
  return 'webp'
}

/**
 * Creates a Gen 2 Cloud Functions v2 (`onObjectFinalized`) processor that resizes uploaded images
 * using `sharp`, prevents infinite trigger loops, writes private variants without download tokens,
 * and optionally notifies Payload via an HMAC-SHA256 signed webhook.
 */
export function createImageResizeProcessor(options: ImageResizeProcessorOptions) {
  return async (event: StorageObjectFinalizedEvent): Promise<ImageResizeResult> => {
    const { name, bucket, contentType, metadata } = event.data

    if (!name) {
      return {
        bucket,
        originalName: '',
        reason: 'missing-name',
        skipped: true,
        variants: [],
      }
    }

    if (!contentType?.startsWith('image/')) {
      return {
        bucket,
        originalName: name,
        reason: 'non-image',
        skipped: true,
        variants: [],
      }
    }

    if (metadata?.resized === 'true') {
      return {
        bucket,
        originalName: name,
        reason: 'already-resized',
        skipped: true,
        variants: [],
      }
    }

    if (options.outputPrefix && matchesPrefix(name, options.outputPrefix)) {
      return {
        bucket,
        originalName: name,
        reason: 'output-prefix',
        skipped: true,
        variants: [],
      }
    }

    if (options.skipPrefixes?.some((prefix) => matchesPrefix(name, prefix))) {
      return {
        bucket,
        originalName: name,
        reason: 'skip-prefix',
        skipped: true,
        variants: [],
      }
    }

    const sharpFn = options.sharpImpl ?? (await import('sharp')).default
    const storageBucket = getStorage(options.app).bucket(bucket)
    const [originalBuffer] = await storageBucket.file(name).download()
    const parsed = path.posix.parse(name)
    const cleanOutputPrefix = options.outputPrefix?.replace(/^\/+|\/+$/g, '')
    const isPrivate = options.private !== false

    const variants: ImageResizeVariantResult[] = []

    for (const variant of options.variants) {
      const targetFormat = variant.format ?? inferFormatFromContentType(contentType)
      let pipeline = sharpFn(originalBuffer)

      if (variant.width || variant.height) {
        pipeline = pipeline.resize({
          fit: variant.fit ?? 'cover',
          height: variant.height,
          width: variant.width,
          withoutEnlargement: true,
        })
      }

      if (targetFormat === 'jpeg') {
        pipeline = pipeline.jpeg(variant.quality ? { quality: variant.quality } : undefined)
      } else if (targetFormat === 'png') {
        pipeline = pipeline.png(variant.quality ? { quality: variant.quality } : undefined)
      } else if (targetFormat === 'avif') {
        pipeline = pipeline.avif(variant.quality ? { quality: variant.quality } : undefined)
      } else {
        pipeline = pipeline.webp(variant.quality ? { quality: variant.quality } : undefined)
      }

      const { data: resizedBuffer, info } = await pipeline.toBuffer({ resolveWithObject: true })
      const ext = targetFormat === 'jpeg' ? 'jpg' : targetFormat
      const variantFilename = `${parsed.name}-${variant.name}.${ext}`
      const key = cleanOutputPrefix
        ? parsed.dir
          ? path.posix.join(cleanOutputPrefix, parsed.dir, variantFilename)
          : path.posix.join(cleanOutputPrefix, variantFilename)
        : parsed.dir
          ? path.posix.join(parsed.dir, variantFilename)
          : variantFilename

      const variantContentType = `image/${targetFormat}`
      const customMetadata: Record<string, string> = {
        originalObject: name,
        resized: 'true',
        variant: variant.name,
      }

      const saveFile = storageBucket.file(key)
      await saveFile.save(resizedBuffer, {
        metadata: {
          contentType: variantContentType,
          metadata: customMetadata,
        },
        resumable: false,
      })

      if (!isPrivate && options.useObjectAcl) {
        await saveFile.makePublic()
      }

      variants.push({
        name: variant.name,
        contentType: variantContentType,
        format: targetFormat,
        height: info.height,
        key,
        size: info.size ?? resizedBuffer.byteLength,
        width: info.width,
      })
    }

    if (options.callbackUrl) {
      await postSignedMediaWebhook({
        callbackUrl: options.callbackUrl,
        fetchImpl: options.fetchImpl,
        payload: {
          bucket,
          ...(metadata?.payloadCollection ? { collection: metadata.payloadCollection } : {}),
          ...(metadata?.payloadDocId ? { docId: metadata.payloadDocId } : {}),
          originalName: name,
          variants,
        },
        secret: options.webhookSecret,
      })
    }

    return {
      bucket,
      originalName: name,
      skipped: false,
      variants,
    }
  }
}
