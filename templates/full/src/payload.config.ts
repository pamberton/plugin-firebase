import {
  createCloudTaskPayloadTask,
  createGcpLogger,
  createVectorSyncHooks,
  firebasePlugin,
  isServerlessRuntime,
  withFirebaseJobs,
} from '@pamberton/plugin-firebase'
import { __DB_IMPORT__ } from '@pamberton/plugin-firebase/__DB_SUBPATH__'
import { firebaseStorage } from '@pamberton/plugin-firebase/storage'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig, slugField } from 'payload'
import sharp from 'sharp'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

const storageBucket =
  process.env.FIREBASE_STORAGE_BUCKET || process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET

const deterministicDemoEmbed = async (text: string): Promise<number[]> => {
  const hash = createHash('sha256').update(text).digest()
  return Array.from({ length: 16 }, (_, idx) => (hash[idx] ?? 0) / 255)
}

const vectorHooks =
  process.env.FIREBASE_VECTOR_SYNC_ENABLED === 'true'
    ? createVectorSyncHooks({
        collectionPath: 'posts_vectors',
        embed: deterministicDemoEmbed,
        getMetadata: (doc) => ({
          slug: doc.slug,
          title: doc.title,
        }),
        getText: (doc) => `${String(doc.title ?? '')}\n${String(doc.summary ?? '')}`.trim(),
        publishedOnly: true,
      })
    : undefined

export default buildConfig({
  admin: {
    importMap: {
      baseDir: path.resolve(dirname),
    },
    user: 'users',
  },
  collections: [
    {
      slug: 'users',
      auth: true,
      fields: [
        {
          name: 'name',
          type: 'text',
        },
        {
          name: 'role',
          type: 'select',
          defaultValue: 'editor',
          options: [
            { label: 'Admin', value: 'admin' },
            { label: 'Editor', value: 'editor' },
            { label: 'Viewer', value: 'viewer' },
          ],
          required: true,
        },
      ],
    },
    {
      slug: 'posts',
      admin: {
        defaultColumns: ['title', 'slug', '_status', 'updatedAt'],
        useAsTitle: 'title',
      },
      fields: [
        {
          name: 'title',
          type: 'text',
          required: true,
        },
        {
          name: 'summary',
          type: 'textarea',
        },
        slugField(),
      ],
      hooks: vectorHooks
        ? {
            afterChange: [vectorHooks.afterChange],
            afterDelete: [vectorHooks.afterDelete],
          }
        : undefined,
      versions: {
        drafts: true,
      },
    },
    {
      slug: 'media',
      fields: [
        {
          name: 'variants',
          type: 'json',
        },
        {
          name: 'moderation',
          type: 'json',
        },
      ],
      upload: {
        staticDir: path.resolve(dirname, 'media'),
      },
    },
  ],
  db: __DB_CALL__,
  editor: lexicalEditor(),
  globals: [
    {
      slug: 'site-settings',
      fields: [
        {
          name: 'bannerText',
          type: 'text',
        },
        {
          name: 'maintenanceMode',
          type: 'checkbox',
          defaultValue: false,
        },
        {
          name: 'featuredLimit',
          type: 'number',
          defaultValue: 5,
        },
      ],
    },
  ],
  jobs: withFirebaseJobs(
    {
      tasks: [
        createCloudTaskPayloadTask({
          inputSchema: [
            { name: 'action', type: 'text', required: true },
            { name: 'payload', type: 'json' },
          ],
          queueName: process.env.FIREBASE_CLOUD_TASK_QUEUE || 'processHeavyJob',
          slug: 'dispatch-heavy-job',
        }),
      ],
    },
    {
      schedulerAccess: {
        allowStaticSecretFallback: Boolean(process.env.CRON_SECRET),
        audience: process.env.FIREBASE_JOBS_OIDC_AUDIENCE || undefined,
      },
    },
  ),
  ...(isServerlessRuntime() ? { logger: createGcpLogger() } : {}),
  plugins: [
    firebasePlugin({
      allowSSOSignup: true,
      appCheck:
        process.env.FIREBASE_APP_CHECK_ENABLED === 'true'
          ? { enabled: true }
          : undefined,
      customClaims: {
        claimFields: ['role'],
        revokeTokensOnChange: true,
      },
      deviceTokens: true,
      firestoreProjections: {
        posts: {
          publishedOnly: true,
        },
      },
      mediaCallback: process.env.FIREBASE_MEDIA_WEBHOOK_SECRET
        ? {
            allowedCollections: ['media'],
          }
        : undefined,
      remoteConfigGlobals: {
        'site-settings': {
          templateType: 'server',
        },
      },
    }),
    ...(storageBucket
      ? [
          firebaseStorage({
            bucket: storageBucket,
            collections: {
              media: true,
            },
          }),
        ]
      : []),
  ],
  secret: process.env.PAYLOAD_SECRET || 'dev-secret_key_change_me_in_production',
  sharp,
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
})
