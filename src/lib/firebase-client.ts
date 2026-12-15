import { getApp, getApps, initializeApp } from 'firebase/app'
import { connectAuthEmulator, getAuth, GoogleAuthProvider } from 'firebase/auth'

import { parseFirebaseWebappConfig } from '../apphosting/webappConfig.js'

const webappConfig = parseFirebaseWebappConfig(
  process.env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG || process.env.FIREBASE_WEBAPP_CONFIG,
)

const firebaseConfig = {
  apiKey:
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    process.env.FIREBASE_API_KEY ||
    webappConfig?.apiKey ||
    'demo-api-key',
  appId:
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID ||
    process.env.FIREBASE_APP_ID ||
    webappConfig?.appId ||
    '',
  authDomain:
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
    process.env.FIREBASE_AUTH_DOMAIN ||
    webappConfig?.authDomain ||
    'demo-project.firebaseapp.com',
  messagingSenderId:
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ||
    process.env.FIREBASE_MESSAGING_SENDER_ID ||
    webappConfig?.messagingSenderId ||
    '',
  projectId:
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    process.env.FIREBASE_PROJECT_ID ||
    webappConfig?.projectId ||
    'demo-project',
  storageBucket:
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    process.env.FIREBASE_STORAGE_BUCKET ||
    webappConfig?.storageBucket ||
    'demo-project.firebasestorage.app',
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig)
export const firebaseApp = app
export const auth = getAuth(app)

if (typeof window !== 'undefined') {
  const emulatorHost =
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    (process.env.USE_FIREBASE_EMULATOR === 'true' || firebaseConfig.projectId.startsWith('demo-')
      ? '127.0.0.1:9099'
      : undefined)

  const authWithState = auth as unknown as { _emulatorConnected?: boolean }
  if (emulatorHost && !authWithState._emulatorConnected) {
    try {
      const emulatorUrl = emulatorHost.startsWith('http') ? emulatorHost : `http://${emulatorHost}`
      connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true })
      authWithState._emulatorConnected = true
    } catch {
      // Ignore if emulator is already connected
    }
  }
}

export const googleProvider = new GoogleAuthProvider()

/**
 * Refreshes and returns the current Firebase user's ID token, or `null` if no user is signed in.
 */
export async function refreshFirebaseIdToken(forceRefresh = true): Promise<null | string> {
  return auth.currentUser ? auth.currentUser.getIdToken(forceRefresh) : null
}
