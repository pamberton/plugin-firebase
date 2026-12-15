import { getApp, getApps, initializeApp } from 'firebase-admin/app'

import { resolveFirebaseEnv } from '../apphosting/env.js'

const resolvedEnv = resolveFirebaseEnv()
const projectId = resolvedEnv.projectId || 'demo-project'
const storageBucket = resolvedEnv.storageBucket

if (
  process.env.USE_FIREBASE_EMULATOR === 'true' ||
  projectId.startsWith('demo-')
) {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
  }
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
  }
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
    process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199'
  }
}

if (!getApps().length) {
  initializeApp({
    projectId,
    ...(storageBucket ? { storageBucket } : {}),
  })
}

export const firebaseAdminApp = getApps()[0] || getApp()
