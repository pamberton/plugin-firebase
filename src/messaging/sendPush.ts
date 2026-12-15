import type { App, FirebaseArrayIndexError } from 'firebase-admin/app'
import type { BaseMessage } from 'firebase-admin/messaging'

import { getMessaging } from 'firebase-admin/messaging'

import '../lib/firebase-admin.js'

/**
 * Maximum number of registration tokens accepted per FCM `sendEachForMulticast` batch.
 */
export const FCM_MULTICAST_LIMIT = 500

/**
 * Maximum number of registration tokens accepted per FCM topic subscription management batch.
 */
export const FCM_TOPIC_MANAGEMENT_LIMIT = 1000

/**
 * FCM error codes indicating a registration token is permanently invalid and should be purged.
 */
export const PERMANENTLY_INVALID_FCM_CODES = new Set<string>([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
])

export interface SendMulticastOptions extends BaseMessage {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * When `true`, validates the message without delivering it.
   */
  dryRun?: boolean
  /**
   * Optional callback invoked with permanently invalid FCM tokens detected across batches.
   */
  onInvalidTokens?: (invalidTokens: string[]) => Promise<void> | void
  /**
   * Target FCM device registration tokens. Automatically deduplicated and chunked in batches of 500.
   */
  tokens: string[]
}

export interface MulticastFailure {
  code?: string
  message: string
  token: string
}

export interface SendMulticastResult {
  batchCount: number
  failureCount: number
  failures: MulticastFailure[]
  invalidTokens: string[]
  successCount: number
}

export interface SendTopicOptions extends BaseMessage {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * When `true`, validates the message without delivering it.
   */
  dryRun?: boolean
  /**
   * Target FCM topic name.
   */
  topic: string
}

export interface TopicManagementOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
}

export interface TopicManagementResult {
  batchCount: number
  errors: FirebaseArrayIndexError[]
  failureCount: number
  successCount: number
}

function normalizeTokens(tokens: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const token of tokens) {
    if (typeof token !== 'string') {
      continue
    }
    const trimmed = token.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/**
 * Deduplicates non-empty FCM registration tokens, splits them into chunks of at most 500,
 * and sends via `getMessaging().sendEachForMulticast`.
 *
 * Collects permanently invalid tokens (`PERMANENTLY_INVALID_FCM_CODES`) and invokes
 * `options.onInvalidTokens` when any are encountered.
 */
export async function sendMulticastChunked(
  options: SendMulticastOptions,
): Promise<SendMulticastResult> {
  const { app, dryRun, onInvalidTokens, tokens, ...message } = options
  const uniqueTokens = normalizeTokens(tokens)

  if (uniqueTokens.length === 0) {
    return {
      batchCount: 0,
      failureCount: 0,
      failures: [],
      invalidTokens: [],
      successCount: 0,
    }
  }

  const messaging = app ? getMessaging(app) : getMessaging()
  const chunks = chunkArray(uniqueTokens, FCM_MULTICAST_LIMIT)

  let successCount = 0
  let failureCount = 0
  const invalidTokens: string[] = []
  const failures: MulticastFailure[] = []

  for (const chunk of chunks) {
    const batchResponse = await messaging.sendEachForMulticast(
      {
        ...message,
        tokens: chunk,
      },
      dryRun,
    )

    successCount += batchResponse.successCount
    failureCount += batchResponse.failureCount

    for (let i = 0; i < batchResponse.responses.length; i += 1) {
      const response = batchResponse.responses[i]
      if (!response || response.success) {
        continue
      }

      const token = chunk[i]
      const code = response.error?.code
      const errorMessage = response.error?.message || 'Unknown FCM error'

      if (token) {
        failures.push({
          code,
          message: errorMessage,
          token,
        })
        if (code && PERMANENTLY_INVALID_FCM_CODES.has(code)) {
          invalidTokens.push(token)
        }
      }
    }
  }

  if (invalidTokens.length > 0 && onInvalidTokens) {
    await onInvalidTokens(invalidTokens)
  }

  return {
    batchCount: chunks.length,
    failureCount,
    failures,
    invalidTokens,
    successCount,
  }
}

/**
 * Sends a push notification to an FCM topic via `getMessaging().send`.
 */
export async function sendTopicNotification(options: SendTopicOptions): Promise<string> {
  const { app, dryRun, topic, ...message } = options
  if (!topic || !topic.trim()) {
    throw new Error('FCM topic must be a non-empty string.')
  }

  const messaging = app ? getMessaging(app) : getMessaging()
  return messaging.send(
    {
      ...message,
      topic: topic.trim(),
    },
    dryRun,
  )
}

async function manageTopicSubscription(
  action: 'subscribe' | 'unsubscribe',
  tokens: string[],
  topic: string,
  options: TopicManagementOptions = {},
): Promise<TopicManagementResult> {
  if (!topic || !topic.trim()) {
    throw new Error('FCM topic must be a non-empty string.')
  }

  const uniqueTokens = normalizeTokens(tokens)
  if (uniqueTokens.length === 0) {
    return {
      batchCount: 0,
      errors: [],
      failureCount: 0,
      successCount: 0,
    }
  }

  const messaging = options.app ? getMessaging(options.app) : getMessaging()
  const chunks = chunkArray(uniqueTokens, FCM_TOPIC_MANAGEMENT_LIMIT)
  const trimmedTopic = topic.trim()

  let successCount = 0
  let failureCount = 0
  const errors: FirebaseArrayIndexError[] = []

  for (let batchIdx = 0; batchIdx < chunks.length; batchIdx += 1) {
    const chunk = chunks[batchIdx]
    const offset = batchIdx * FCM_TOPIC_MANAGEMENT_LIMIT
    const response =
      action === 'subscribe'
        ? await messaging.subscribeToTopic(chunk, trimmedTopic)
        : await messaging.unsubscribeFromTopic(chunk, trimmedTopic)

    successCount += response.successCount
    failureCount += response.failureCount
    for (const err of response.errors) {
      errors.push({
        error: err.error,
        index: err.index + offset,
      })
    }
  }

  return {
    batchCount: chunks.length,
    errors,
    failureCount,
    successCount,
  }
}

/**
 * Subscribes FCM registration tokens to a topic in chunks of up to 1000 tokens.
 */
export async function subscribeTokensToTopic(
  tokens: string[],
  topic: string,
  options?: TopicManagementOptions,
): Promise<TopicManagementResult> {
  return manageTopicSubscription('subscribe', tokens, topic, options)
}

/**
 * Unsubscribes FCM registration tokens from a topic in chunks of up to 1000 tokens.
 */
export async function unsubscribeTokensFromTopic(
  tokens: string[],
  topic: string,
  options?: TopicManagementOptions,
): Promise<TopicManagementResult> {
  return manageTopicSubscription('unsubscribe', tokens, topic, options)
}
