import {
  createCloudVisionModerator,
  createImageResizeProcessor,
  createMediaModerationProcessor,
  postSignedMediaWebhook,
} from '@pamberton/plugin-firebase/functions'
import { getApps, initializeApp } from 'firebase-admin/app'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import * as logger from 'firebase-functions/logger'
import { onObjectFinalized } from 'firebase-functions/v2/storage'
import { onTaskDispatched } from 'firebase-functions/v2/tasks'

if (!getApps().length) {
  initializeApp()
}

const region = process.env.DEPLOY_REGION || 'asia-southeast1'

const resizeProcessor = createImageResizeProcessor({
  outputPrefix: 'variants',
  variants: [
    { fit: 'cover', format: 'webp', height: 300, name: 'thumbnail', quality: 80, width: 400 },
    { fit: 'inside', format: 'webp', height: 900, name: 'card', quality: 85, width: 1200 },
  ],
})

const moderationProcessor = createMediaModerationProcessor({
  moderator: createCloudVisionModerator(),
  quarantinePrefix: 'quarantine',
})

export const onMediaUploaded = onObjectFinalized({ region }, async (event) => {
  const resizeResult = await resizeProcessor(event)
  if (resizeResult.skipped) {
    logger.info('Skipping object resize', { name: event.data.name, reason: resizeResult.reason })
    return
  }

  const moderationResult = await moderationProcessor(event)

  const callbackBase = process.env.PAYLOAD_SERVER_URL
  const webhookSecret =
    process.env.MEDIA_WEBHOOK_SECRET || process.env.FIREBASE_MEDIA_WEBHOOK_SECRET
  if (callbackBase && webhookSecret) {
    await postSignedMediaWebhook({
      callbackUrl: `${callbackBase.replace(/\/$/, '')}/api/firebase/media-callback`,
      payload: {
        bucket: event.data.bucket,
        collection: event.data.metadata?.payloadCollection || 'media',
        docId: event.data.metadata?.payloadDocId,
        filename: event.data.name?.split('/').pop(),
        moderation: moderationResult.skipped
          ? undefined
          : {
              categories: moderationResult.scores,
              flagged: moderationResult.flagged,
              quarantinedKey: moderationResult.quarantinedKey,
              status: moderationResult.flagged ? 'flagged' : 'approved',
            },
        originalName: event.data.name,
        variants: resizeResult.variants,
      },
      secret: webhookSecret,
    })
  }
})

export const processHeavyJob = onTaskDispatched(
  {
    region,
    retryConfig: { maxAttempts: 3, minBackoffSeconds: 10 },
  },
  async (req) => {
    const db = getFirestore()
    await db.collection('task_runs').add({
      data: req.data,
      executedAt: FieldValue.serverTimestamp(),
    })
    logger.info('Processed heavy job task', { data: req.data })
  },
)
