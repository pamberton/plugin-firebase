import type { App } from 'firebase-admin/app'
import type { TaskConfig } from 'payload'

import { sendMulticastChunked, sendTopicNotification } from './sendPush.js'

export interface SendPushTaskInput {
  body: string
  data?: Record<string, unknown>
  dryRun?: boolean
  title: string
  tokens?: string[]
  topic?: string
  userIds?: string[]
}

export interface SendPushTaskOutput {
  failureCount: number
  messageId?: string
  purgedTokenCount: number
  successCount: number
}

/**
 * Configuration options for the Payload FCM push notification background job task.
 */
export interface SendPushTaskOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * Slug of the Payload collection storing FCM device tokens. Defaults to `'device-tokens'`.
   */
  deviceTokensSlug?: string
  /**
   * How permanently invalid FCM tokens should be handled in Payload.
   * `'deactivate'` sets `active: false`; `'delete'` removes the records. Defaults to `'deactivate'`.
   */
  purgeMode?: 'deactivate' | 'delete'
  /**
   * Number of job retry attempts on failure. Defaults to `2`.
   */
  retries?: number
  /**
   * Payload job task slug. Defaults to `'firebase-send-push'`.
   */
  slug?: string
}

const PURGE_CHUNK_SIZE = 500

function serializeFcmData(data?: Record<string, unknown>): Record<string, string> | undefined {
  if (!data || typeof data !== 'object') {
    return undefined
  }
  const serialized: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) {
      continue
    }
    serialized[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return Object.keys(serialized).length > 0 ? serialized : undefined
}

/**
 * Creates a Payload Jobs `TaskConfig` that sends FCM push notifications to a topic,
 * explicit token list, or resolved user device tokens, automatically purging/deactivating
 * permanently invalid tokens.
 */
export function createSendPushNotificationTask(
  options: SendPushTaskOptions = {},
): TaskConfig<{ input: SendPushTaskInput; output: SendPushTaskOutput }> {
  const slug = options.slug || 'firebase-send-push'
  const deviceTokensSlug = options.deviceTokensSlug || 'device-tokens'
  const purgeMode = options.purgeMode ?? 'deactivate'

  return {
    slug,
    handler: async ({ input, req }) => {
      const fcmData = serializeFcmData(input.data)
      const notification = {
        body: input.body,
        title: input.title,
      }

      if (input.topic) {
        const messageId = await sendTopicNotification({
          app: options.app,
          data: fcmData,
          dryRun: Boolean(input.dryRun),
          notification,
          topic: input.topic,
        })

        return {
          output: {
            failureCount: 0,
            messageId,
            purgedTokenCount: 0,
            successCount: 1,
          },
        }
      }

      const resolvedTokens: string[] = Array.isArray(input.tokens) ? [...input.tokens] : []

      if (Array.isArray(input.userIds) && input.userIds.length > 0 && req?.payload) {
        const tokenDocs = await req.payload.find({
          collection: deviceTokensSlug,
          limit: 0,
          overrideAccess: true,
          pagination: false,
          req,
          where: {
            active: {
              equals: true,
            },
            user: {
              in: input.userIds,
            },
          },
        })

        for (const doc of tokenDocs?.docs ?? []) {
          const tokenValue = (doc as { token?: unknown }).token
          if (typeof tokenValue === 'string' && tokenValue.trim()) {
            resolvedTokens.push(tokenValue)
          }
        }
      }

      let purgedTokenCount = 0

      const result = await sendMulticastChunked({
        app: options.app,
        data: fcmData,
        dryRun: Boolean(input.dryRun),
        notification,
        onInvalidTokens: async (invalidTokens) => {
          if (!req?.payload || invalidTokens.length === 0) {
            return
          }

          for (let i = 0; i < invalidTokens.length; i += PURGE_CHUNK_SIZE) {
            const batch = invalidTokens.slice(i, i + PURGE_CHUNK_SIZE)
            if (purgeMode === 'delete') {
              const deleted = await req.payload.delete({
                collection: deviceTokensSlug,
                overrideAccess: true,
                req,
                where: {
                  token: {
                    in: batch,
                  },
                },
              })
              purgedTokenCount += Array.isArray(deleted?.docs) ? deleted.docs.length : batch.length
            } else {
              const updated = await req.payload.update({
                collection: deviceTokensSlug,
                data: {
                  active: false,
                },
                overrideAccess: true,
                req,
                where: {
                  token: {
                    in: batch,
                  },
                },
              })
              purgedTokenCount += Array.isArray(updated?.docs) ? updated.docs.length : batch.length
            }
          }
        },
        tokens: resolvedTokens,
      })

      return {
        output: {
          failureCount: result.failureCount,
          purgedTokenCount,
          successCount: result.successCount,
        },
      }
    },
    inputSchema: [
      {
        name: 'title',
        type: 'text',
        required: true,
      },
      {
        name: 'body',
        type: 'textarea',
        required: true,
      },
      {
        name: 'topic',
        type: 'text',
      },
      {
        name: 'tokens',
        type: 'text',
        hasMany: true,
      },
      {
        name: 'userIds',
        type: 'text',
        hasMany: true,
      },
      {
        name: 'data',
        type: 'json',
      },
      {
        name: 'dryRun',
        type: 'checkbox',
      },
    ],
    outputSchema: [
      {
        name: 'successCount',
        type: 'number',
      },
      {
        name: 'failureCount',
        type: 'number',
      },
      {
        name: 'purgedTokenCount',
        type: 'number',
      },
      {
        name: 'messageId',
        type: 'text',
      },
    ],
    retries: options.retries ?? 2,
  }
}
