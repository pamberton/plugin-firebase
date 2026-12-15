import type { App } from 'firebase-admin/app'

import { applicationDefault } from 'firebase-admin/app'
import { getStorage } from 'firebase-admin/storage'
import path from 'node:path'

import type { StorageObjectFinalizedEvent } from './imageResize.js'

import { firebaseAdminApp } from '../lib/firebase-admin.js'
import { postSignedMediaWebhook } from './webhook.js'

export type ModerationLikelihood =
  'LIKELY' | 'POSSIBLE' | 'UNKNOWN' | 'UNLIKELY' | 'VERY_LIKELY' | 'VERY_UNLIKELY'

export type ModerationCategory = 'adult' | 'medical' | 'racy' | 'spoof' | 'violence'

export type SafeSearchScores = Partial<Record<ModerationCategory, ModerationLikelihood>>

export type ModeratorFn = (event: StorageObjectFinalizedEvent) => Promise<SafeSearchScores>

export interface CloudVisionModeratorOptions {
  /**
   * Optional Firebase Admin App instance whose credential is used to mint GCP OAuth tokens.
   */
  app?: App
  /**
   * Optional fetch implementation for calling the Cloud Vision API or metadata server.
   */
  fetchImpl?: typeof fetch
  /**
   * Optional custom access token provider (useful for tests or custom GCP auth).
   */
  getAccessToken?: () => Promise<string>
}

export interface MediaModerationProcessorOptions {
  /**
   * Optional Firebase Admin App instance.
   */
  app?: App
  /**
   * Optional Payload webhook URL notified via signed POST after moderation completes.
   */
  callbackUrl?: string
  /**
   * SafeSearch categories checked against `rejectAtOrAbove`.
   * @default ['adult', 'violence', 'racy', 'medical', 'spoof']
   */
  categories?: ModerationCategory[]
  /**
   * Optional fetch implementation for Cloud Vision / webhook requests.
   */
  fetchImpl?: typeof fetch
  /**
   * Custom moderation function. Defaults to `createCloudVisionModerator({ app, fetchImpl })`.
   */
  moderator?: ModeratorFn
  /**
   * Whether to move flagged objects to `quarantinePrefix`.
   * @default true
   */
  quarantineOnFlag?: boolean
  /**
   * Destination prefix for quarantined objects. Also automatically skipped to avoid loops.
   * @default 'quarantine/'
   */
  quarantinePrefix?: string
  /**
   * Minimum SafeSearch likelihood level treated as a moderation failure.
   * @default 'LIKELY'
   */
  rejectAtOrAbove?: ModerationLikelihood
  /**
   * Additional object prefixes to skip during moderation.
   */
  skipPrefixes?: string[]
  /**
   * Skip objects tagged with `metadata.resized === 'true'` to avoid moderating generated thumbnails.
   * @default true
   */
  skipResized?: boolean
  /**
   * Shared HMAC-SHA256 secret used to sign `callbackUrl` requests.
   */
  webhookSecret?: string
}

export interface MediaModerationResult {
  bucket: string
  flagged: boolean
  originalName: string
  quarantinedKey?: string
  reason?: string
  scores?: SafeSearchScores
  skipped: boolean
  status: 'approved' | 'flagged' | 'skipped'
}

const LIKELIHOOD_RANK: Record<ModerationLikelihood, number> = {
  LIKELY: 4,
  POSSIBLE: 3,
  UNKNOWN: 0,
  UNLIKELY: 2,
  VERY_LIKELY: 5,
  VERY_UNLIKELY: 1,
}

const DEFAULT_CATEGORIES: ModerationCategory[] = ['adult', 'violence', 'racy', 'medical', 'spoof']

function matchesPrefix(objectName: string, prefix: string): boolean {
  const clean = prefix.replace(/^\/+|\/+$/g, '')
  if (!clean) {
    return false
  }
  return objectName === clean || objectName.startsWith(`${clean}/`)
}

async function resolveGcpAccessToken(options?: CloudVisionModeratorOptions): Promise<string> {
  if (options?.getAccessToken) {
    return await options.getAccessToken()
  }

  const app = options?.app ?? firebaseAdminApp
  const hasAdcEnv = Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.K_SERVICE ||
    process.env.FUNCTION_TARGET ||
    process.env.GCE_METADATA_HOST,
  )
  const credential =
    options?.app || !options?.fetchImpl || hasAdcEnv
      ? (app.options.credential ?? applicationDefault())
      : undefined
  try {
    if (credential && typeof credential.getAccessToken === 'function') {
      const tokenResult = await credential.getAccessToken()
      if (tokenResult?.access_token) {
        return tokenResult.access_token
      }
    }
  } catch {
    // Fall through to GCE metadata server when ADC is unavailable locally
  }

  const fetchFn = options?.fetchImpl ?? fetch
  const metadataResponse = await fetchFn(
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    {
      headers: {
        'Metadata-Flavor': 'Google',
      },
    },
  )
  if (!metadataResponse.ok) {
    throw new Error(
      `Failed to obtain GCP access token for Cloud Vision moderation (status ${metadataResponse.status}).`,
    )
  }
  const tokenJson = (await metadataResponse.json()) as { access_token?: string }
  if (!tokenJson.access_token) {
    throw new Error('Metadata server response did not include access_token.')
  }
  return tokenJson.access_token
}

/**
 * Creates a Cloud Vision SafeSearch moderator (`SAFE_SEARCH_DETECTION`) using GCP ADC or metadata tokens.
 */
export function createCloudVisionModerator(options?: CloudVisionModeratorOptions): ModeratorFn {
  const fetchFn = options?.fetchImpl ?? fetch

  return async (event) => {
    const { name, bucket } = event.data
    if (!name) {
      throw new Error('Cannot moderate storage object without a name.')
    }

    const accessToken = await resolveGcpAccessToken(options)
    const response = await fetchFn('https://vision.googleapis.com/v1/images:annotate', {
      body: JSON.stringify({
        requests: [
          {
            features: [{ type: 'SAFE_SEARCH_DETECTION' }],
            image: {
              source: {
                imageUri: `gs://${bucket}/${name}`,
              },
            },
          },
        ],
      }),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    if (!response.ok) {
      throw new Error(`Cloud Vision API request failed with status ${response.status}.`)
    }

    const json = (await response.json()) as {
      responses?: Array<{
        error?: { message?: string }
        safeSearchAnnotation?: SafeSearchScores
      }>
    }

    const firstResult = json.responses?.[0]
    if (firstResult?.error) {
      throw new Error(
        `Cloud Vision SafeSearch failed: ${firstResult.error.message ?? 'unknown error'}`,
      )
    }

    return firstResult?.safeSearchAnnotation ?? {}
  }
}

/**
 * Creates a Gen 2 Cloud Functions v2 (`onObjectFinalized`) media moderation processor
 * that evaluates SafeSearch scores, quarantines flagged files, and sends signed Payload webhooks.
 */
export function createMediaModerationProcessor(options: MediaModerationProcessorOptions = {}) {
  const rejectAtOrAbove = options.rejectAtOrAbove ?? 'LIKELY'
  const thresholdRank = LIKELIHOOD_RANK[rejectAtOrAbove]
  const categories = options.categories ?? DEFAULT_CATEGORIES
  const quarantinePrefix = options.quarantinePrefix ?? 'quarantine/'
  const quarantineOnFlag = options.quarantineOnFlag ?? true
  const skipResized = options.skipResized ?? true
  const moderator =
    options.moderator ??
    createCloudVisionModerator({
      app: options.app,
      fetchImpl: options.fetchImpl,
    })

  return async (event: StorageObjectFinalizedEvent): Promise<MediaModerationResult> => {
    const { name, bucket, contentType, metadata } = event.data

    if (!name) {
      return {
        bucket,
        flagged: false,
        originalName: '',
        reason: 'missing-name',
        skipped: true,
        status: 'skipped',
      }
    }

    if (!contentType?.startsWith('image/')) {
      return {
        bucket,
        flagged: false,
        originalName: name,
        reason: 'non-image',
        skipped: true,
        status: 'skipped',
      }
    }

    if (metadata?.moderated === 'true') {
      return {
        bucket,
        flagged: false,
        originalName: name,
        reason: 'already-moderated',
        skipped: true,
        status: 'skipped',
      }
    }

    if (skipResized && metadata?.resized === 'true') {
      return {
        bucket,
        flagged: false,
        originalName: name,
        reason: 'resized-variant',
        skipped: true,
        status: 'skipped',
      }
    }

    if (quarantinePrefix && matchesPrefix(name, quarantinePrefix)) {
      return {
        bucket,
        flagged: false,
        originalName: name,
        reason: 'quarantine-prefix',
        skipped: true,
        status: 'skipped',
      }
    }

    if (options.skipPrefixes?.some((prefix) => matchesPrefix(name, prefix))) {
      return {
        bucket,
        flagged: false,
        originalName: name,
        reason: 'skip-prefix',
        skipped: true,
        status: 'skipped',
      }
    }

    const scores = await moderator(event)
    const flagged = categories.some((category) => {
      const score = scores[category]
      if (!score) {
        return false
      }
      return (LIKELIHOOD_RANK[score] ?? 0) >= thresholdRank
    })

    let quarantinedKey: string | undefined
    if (flagged && quarantineOnFlag && quarantinePrefix) {
      const cleanPrefix = quarantinePrefix.replace(/^\/+|\/+$/g, '')
      quarantinedKey = path.posix.join(cleanPrefix, name.replace(/^\/+/, ''))
      await getStorage(options.app).bucket(bucket).file(name).move(quarantinedKey)
    }

    const status = flagged ? 'flagged' : 'approved'

    if (options.callbackUrl) {
      await postSignedMediaWebhook({
        callbackUrl: options.callbackUrl,
        fetchImpl: options.fetchImpl,
        payload: {
          bucket,
          ...(metadata?.payloadCollection ? { collection: metadata.payloadCollection } : {}),
          ...(metadata?.payloadDocId ? { docId: metadata.payloadDocId } : {}),
          moderation: {
            categories: scores,
            flagged,
            ...(quarantinedKey ? { quarantinedKey } : {}),
            status,
          },
          originalName: name,
        },
        secret: options.webhookSecret,
      })
    }

    return {
      bucket,
      flagged,
      originalName: name,
      ...(quarantinedKey ? { quarantinedKey } : {}),
      scores,
      skipped: false,
      status,
    }
  }
}
