import type { CollectionAfterChangeHook, CollectionSlug, PayloadHandler, Where } from 'payload'

import { createHmac, timingSafeEqual } from 'node:crypto'
import path from 'node:path'

import { enqueueFirebaseTask } from '../jobs/cloudTasks.js'

export const MEDIA_WEBHOOK_SIGNATURE_HEADER = 'x-firebase-signature'
export const MEDIA_WEBHOOK_TIMESTAMP_HEADER = 'x-firebase-timestamp'
const DEFAULT_MAX_TIMESTAMP_AGE_SECONDS = 300

export interface MediaWebhookVariant {
  contentType: string
  filename?: string
  format: string
  height?: number
  key: string
  name: string
  size: number
  width?: number
}

export interface MediaWebhookModeration {
  categories?: Record<string, string>
  flagged: boolean
  quarantinedKey?: string
  status: 'approved' | 'flagged'
}

export interface MediaCallbackPayload {
  bucket?: string
  collection?: string
  docId?: number | string
  filename?: string
  moderation?: MediaWebhookModeration
  originalName?: string
  prefix?: string
  variants?: MediaWebhookVariant[]
}

export interface MediaCallbackEndpointOptions {
  /**
   * Allowlist of Payload collection slugs permitted to be updated by this webhook.
   * Defaults to `[collection]` (which defaults to `['media']`).
   */
  allowedCollections?: CollectionSlug[]
  /**
   * Default Payload upload collection slug when `collection` is not included in the webhook body.
   * @default 'media'
   */
  collection?: CollectionSlug
  /**
   * Optional custom mapper to transform the verified webhook payload and matched document
   * into the `data` object passed to `payload.update`.
   */
  mapUpdateData?: (
    payload: MediaCallbackPayload,
    doc: Record<string, unknown>,
  ) => Record<string, unknown>
  /**
   * Maximum allowed age (and clock skew) in seconds for signed `X-Firebase-Timestamp` headers.
   * Set to `0` to disable timestamp replay enforcement.
   * @default 300
   */
  maxTimestampAgeSeconds?: number
  /**
   * Explicit HMAC-SHA256 shared secret. Takes precedence over `secretEnvVar`.
   */
  secret?: string
  /**
   * Environment variable name containing the HMAC-SHA256 shared secret.
   * @default 'FIREBASE_MEDIA_WEBHOOK_SECRET'
   */
  secretEnvVar?: string
  /**
   * Request header carrying the HMAC-SHA256 signature (`sha256=<hex>`).
   * @default 'x-firebase-signature'
   */
  signatureHeader?: string
  /**
   * Request header carrying the Unix epoch timestamp (in seconds) signed into the webhook HMAC.
   * @default 'x-firebase-timestamp'
   */
  timestampHeader?: string
}

export interface MediaWebhookVerifyOptions {
  /**
   * Maximum allowed clock skew/age in seconds when `timestamp` is provided.
   * Set to `0` to skip age validation.
   */
  maxAgeSeconds?: number
  /**
   * Optional reference timestamp in milliseconds (primarily for testing). Defaults to `Date.now()`.
   */
  nowMs?: number
  /**
   * Unix epoch timestamp string (in seconds) sent alongside the webhook signature.
   */
  timestamp?: string
}

export interface UploadProcessingHookPayload {
  bucket?: string
  collection: string
  docId: number | string
  filename?: string
  mimeType?: string
  operation: 'create' | 'update'
  prefix?: string
}

export interface UploadProcessingHookOptions {
  /**
   * Optional bucket name included in dispatched webhook/task payloads.
   */
  bucket?: string
  /**
   * Optional HTTP callback URL to POST a signed JSON payload when an upload document changes.
   */
  callbackUrl?: string
  /**
   * Optional custom task enqueuer (overrides `queueName` when provided).
   */
  enqueueTask?: (payload: UploadProcessingHookPayload) => Promise<void> | void
  /**
   * Optional fetch implementation for testing or custom transports.
   */
  fetchImpl?: typeof fetch
  /**
   * Optional Firebase Cloud Tasks queue name (`onTaskDispatched` Gen 2 Function).
   */
  queueName?: string
  /**
   * HMAC-SHA256 secret used when signing `callbackUrl` requests.
   */
  secret?: string
  /**
   * Environment variable name for the HMAC-SHA256 secret fallback.
   * @default 'FIREBASE_MEDIA_WEBHOOK_SECRET'
   */
  secretEnvVar?: string
}

export interface PostSignedMediaWebhookOptions {
  callbackUrl: string
  fetchImpl?: typeof fetch
  payload: unknown
  secret?: string
}

/**
 * Signs a serialized webhook JSON payload using HMAC-SHA256, returning `sha256=<hex>`.
 * When `timestamp` is provided, signs `${timestamp}.${payload}` for replay protection.
 */
export function signMediaWebhookPayload(
  payload: string,
  secret: string,
  timestamp?: string,
): string {
  const signedInput = timestamp !== undefined ? `${timestamp}.${payload}` : payload
  const digest = createHmac('sha256', secret).update(signedInput).digest('hex')
  return `sha256=${digest}`
}

/**
 * Verifies a `sha256=<hex>` HMAC-SHA256 webhook signature in constant time,
 * optionally validating the signed epoch-second timestamp window.
 */
export function verifyMediaWebhookSignature(
  payload: string,
  signature: string,
  secret: string,
  options?: MediaWebhookVerifyOptions,
): boolean {
  if (typeof payload !== 'string' || !signature || !secret) {
    return false
  }

  const timestamp = options?.timestamp
  if (timestamp !== undefined) {
    if (!/^\d+$/.test(timestamp)) {
      return false
    }
    const maxAgeSeconds = options?.maxAgeSeconds ?? 0
    if (maxAgeSeconds > 0) {
      const tsSeconds = Number(timestamp)
      const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000)
      if (!Number.isFinite(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > maxAgeSeconds) {
        return false
      }
    }
  }

  const expected = signMediaWebhookPayload(payload, secret, timestamp)
  const expectedBuf = Buffer.from(expected, 'utf8')
  const actualBuf = Buffer.from(signature, 'utf8')
  if (expectedBuf.byteLength !== actualBuf.byteLength) {
    return false
  }
  return timingSafeEqual(expectedBuf, actualBuf)
}

/**
 * Sends a JSON POST request to a webhook endpoint with `X-Firebase-Timestamp` and
 * `X-Firebase-Signature` HMAC-SHA256 headers when `secret` is configured.
 */
export async function postSignedMediaWebhook(
  options: PostSignedMediaWebhookOptions,
): Promise<Response> {
  const body = JSON.stringify(options.payload)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (options.secret) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    headers['X-Firebase-Timestamp'] = timestamp
    headers['X-Firebase-Signature'] = signMediaWebhookPayload(body, options.secret, timestamp)
  }
  const fetchFn = options.fetchImpl ?? fetch
  const response = await fetchFn(options.callbackUrl, {
    body,
    headers,
    method: 'POST',
  })
  if (!response.ok) {
    throw new Error(`Media webhook callback failed with status ${response.status}.`)
  }
  return response
}

function readWebhookHeader(
  headers: Headers | Record<string, unknown> | undefined,
  headerName: string,
): string | undefined {
  if (!headers) {
    return undefined
  }
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(headerName) ?? undefined
  }
  const lower = headerName.toLowerCase()
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === lower && typeof value === 'string') {
      return value
    }
  }
  return undefined
}

async function readRawRequestBody(req: Parameters<PayloadHandler>[0]): Promise<string> {
  if (typeof req.text === 'function') {
    return await req.text()
  }
  const maybeBody = (req as { body?: unknown }).body
  if (typeof maybeBody === 'string') {
    return maybeBody
  }
  if (maybeBody && typeof maybeBody === 'object') {
    return JSON.stringify(maybeBody)
  }
  return ''
}

/**
 * Creates a Payload custom endpoint handler (`PayloadHandler`) that verifies HMAC-SHA256 signatures
 * from Gen 2 Cloud Functions and updates matching upload documents with resize/moderation metadata
 * while setting `context: { skipMediaProcessing: true }` to prevent hook loops.
 */
export function createMediaCallbackEndpoint(
  options: MediaCallbackEndpointOptions = {},
): PayloadHandler {
  const defaultCollection: CollectionSlug = options.collection ?? 'media'
  const allowedCollections = new Set<string>(
    options.allowedCollections?.length ? options.allowedCollections : [defaultCollection],
  )
  const secretEnvVar = options.secretEnvVar ?? 'FIREBASE_MEDIA_WEBHOOK_SECRET'
  const signatureHeader = options.signatureHeader ?? MEDIA_WEBHOOK_SIGNATURE_HEADER
  const timestampHeader = options.timestampHeader ?? MEDIA_WEBHOOK_TIMESTAMP_HEADER
  const maxTimestampAgeSeconds = options.maxTimestampAgeSeconds ?? DEFAULT_MAX_TIMESTAMP_AGE_SECONDS

  return async (req) => {
    const secret = options.secret ?? process.env[secretEnvVar]
    if (!secret) {
      return Response.json({ error: 'Media webhook secret is not configured.' }, { status: 500 })
    }

    const rawBody = await readRawRequestBody(req)
    const signature = readWebhookHeader(req.headers, signatureHeader) ?? ''
    const timestamp = readWebhookHeader(req.headers, timestampHeader)

    if (maxTimestampAgeSeconds > 0 && !timestamp) {
      return Response.json({ error: 'Missing webhook timestamp.' }, { status: 401 })
    }

    const signatureValid =
      timestamp !== undefined
        ? verifyMediaWebhookSignature(rawBody, signature, secret, {
            maxAgeSeconds: maxTimestampAgeSeconds,
            timestamp,
          })
        : verifyMediaWebhookSignature(rawBody, signature, secret)

    if (!signatureValid) {
      return Response.json({ error: 'Invalid webhook signature.' }, { status: 401 })
    }

    let parsedPayload: MediaCallbackPayload
    try {
      parsedPayload = JSON.parse(rawBody) as MediaCallbackPayload
    } catch {
      return Response.json({ error: 'Invalid JSON webhook payload.' }, { status: 400 })
    }

    const collectionSlug: CollectionSlug = parsedPayload.collection ?? defaultCollection
    if (!allowedCollections.has(collectionSlug)) {
      return Response.json(
        { error: `Collection "${collectionSlug}" is not allowed for media callbacks.` },
        { status: 403 },
      )
    }

    let matchedDoc: Record<string, unknown> | undefined

    if (parsedPayload.docId !== undefined && parsedPayload.docId !== null) {
      const found = await req.payload.findByID({
        id: parsedPayload.docId,
        collection: collectionSlug,
        disableErrors: true,
        overrideAccess: true,
      })
      matchedDoc = found as unknown as Record<string, unknown> | undefined
    } else if (parsedPayload.filename || parsedPayload.originalName) {
      const lookupFilename =
        parsedPayload.filename ?? path.posix.basename(parsedPayload.originalName!)
      const inferredDir = parsedPayload.originalName
        ? path.posix.dirname(parsedPayload.originalName.replace(/^\/+/, ''))
        : undefined
      const inferredPrefix = inferredDir && inferredDir !== '.' ? inferredDir : undefined
      const effectivePrefix = parsedPayload.prefix ?? inferredPrefix

      let docs: Record<string, unknown>[] = []
      if (effectivePrefix) {
        const prefixWhere: Where = {
          and: [
            { filename: { equals: lookupFilename } },
            { prefix: { equals: effectivePrefix } },
          ],
        }
        const prefixResult = await req.payload.find({
          collection: collectionSlug,
          limit: 2,
          overrideAccess: true,
          where: prefixWhere,
        })
        docs = (prefixResult.docs as unknown as Record<string, unknown>[]) ?? []
      }

      if (docs.length === 0 && parsedPayload.prefix === undefined) {
        const fallbackResult = await req.payload.find({
          collection: collectionSlug,
          limit: 2,
          overrideAccess: true,
          where: {
            filename: {
              equals: lookupFilename,
            },
          },
        })
        docs = (fallbackResult.docs as unknown as Record<string, unknown>[]) ?? []
      }

      if (docs.length > 1) {
        return Response.json(
          { error: `Ambiguous upload document match for filename "${lookupFilename}".` },
          { status: 409 },
        )
      }

      matchedDoc = docs[0]
    } else {
      return Response.json(
        { error: 'Webhook payload must include docId, filename, or originalName.' },
        { status: 400 },
      )
    }

    if (!matchedDoc || matchedDoc.id === undefined) {
      return Response.json({ error: 'Matching upload document not found.' }, { status: 404 })
    }

    const updateData = options.mapUpdateData
      ? options.mapUpdateData(parsedPayload, matchedDoc)
      : {
          ...(parsedPayload.variants ? { variants: parsedPayload.variants } : {}),
          ...(parsedPayload.moderation ? { moderation: parsedPayload.moderation } : {}),
        }

    const updatedDoc = await req.payload.update({
      id: matchedDoc.id as number | string,
      collection: collectionSlug,
      context: { skipMediaProcessing: true },
      data: updateData,
      overrideAccess: true,
    })

    return Response.json({ doc: updatedDoc, ok: true }, { status: 200 })
  }
}

/**
 * Creates a Payload `CollectionAfterChangeHook` that skips internal webhook updates
 * (`context.skipMediaProcessing === true`) and triggers downstream Firebase Cloud Tasks or callbacks.
 */
export function createUploadProcessingHook(
  options: UploadProcessingHookOptions = {},
): CollectionAfterChangeHook {
  const secretEnvVar = options.secretEnvVar ?? 'FIREBASE_MEDIA_WEBHOOK_SECRET'

  return async ({ collection, context, doc, operation }) => {
    if (context?.skipMediaProcessing) {
      return doc
    }

    const docRecord = doc as {
      filename?: string
      id?: number | string
      mimeType?: string
      prefix?: string
    }

    if (!docRecord?.filename || docRecord.id === undefined) {
      return doc
    }

    const hookPayload: UploadProcessingHookPayload = {
      ...(options.bucket ? { bucket: options.bucket } : {}),
      collection: collection.slug,
      docId: docRecord.id,
      filename: docRecord.filename,
      ...(docRecord.mimeType ? { mimeType: docRecord.mimeType } : {}),
      operation,
      ...(docRecord.prefix ? { prefix: docRecord.prefix } : {}),
    }

    if (options.enqueueTask) {
      await options.enqueueTask(hookPayload)
    } else if (options.queueName) {
      await enqueueFirebaseTask(options.queueName, hookPayload)
    }

    if (options.callbackUrl) {
      const secret = options.secret ?? process.env[secretEnvVar]
      await postSignedMediaWebhook({
        callbackUrl: options.callbackUrl,
        fetchImpl: options.fetchImpl,
        payload: hookPayload,
        secret,
      })
    }

    return doc
  }
}
