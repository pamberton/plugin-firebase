import { firebasePlugin } from '@pamberton/plugin-firebase'
import { __DB_IMPORT__ } from '@pamberton/plugin-firebase/__DB_SUBPATH__'
import { firebaseStorage } from '@pamberton/plugin-firebase/storage'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'
import sharp from 'sharp'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

const storageBucket =
  process.env.FIREBASE_STORAGE_BUCKET || process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET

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
      ],
    },
    {
      slug: 'media',
      fields: [],
      upload: {
        staticDir: path.resolve(dirname, 'media'),
      },
    },
  ],
  db: __DB_CALL__,
  editor: lexicalEditor(),
  plugins: [
    firebasePlugin({
      allowSSOSignup: true,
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
