export interface FirebaseWebappConfig {
  apiKey?: string
  appId?: string
  authDomain?: string
  databaseURL?: string
  measurementId?: string
  messagingSenderId?: string
  projectId?: string
  storageBucket?: string
}

export interface FirebaseServerConfig {
  databaseURL?: string
  locationId?: string
  projectId?: string
  storageBucket?: string
}

export interface ResolvedFirebaseEnv {
  client: FirebaseWebappConfig
  projectId?: string
  storageBucket?: string
}

function parseJsonObject<T extends object>(raw: string | undefined): null | T {
  if (!raw || typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as T
    }
    return null
  } catch {
    return null
  }
}

/**
 * Safely parses Firebase App Hosting's `FIREBASE_WEBAPP_CONFIG` (or `NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG`) JSON payload.
 */
export function parseFirebaseWebappConfig(
  raw: string | undefined = process.env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG ||
    process.env.FIREBASE_WEBAPP_CONFIG,
): FirebaseWebappConfig | null {
  return parseJsonObject<FirebaseWebappConfig>(raw)
}

/**
 * Safely parses Firebase's server-side `FIREBASE_CONFIG` JSON payload.
 */
export function parseFirebaseConfig(
  raw: string | undefined = process.env.FIREBASE_CONFIG,
): FirebaseServerConfig | null {
  return parseJsonObject<FirebaseServerConfig>(raw)
}

/**
 * Resolves unified Firebase project, storage bucket, and client SDK configuration from
 * explicit environment variables (`FIREBASE_*` / `NEXT_PUBLIC_FIREBASE_*`) with automatic
 * fallback to `FIREBASE_WEBAPP_CONFIG` and `FIREBASE_CONFIG`.
 */
export function resolveFirebaseEnv(env: NodeJS.ProcessEnv = process.env): ResolvedFirebaseEnv {
  const webapp = parseFirebaseWebappConfig(
    env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG || env.FIREBASE_WEBAPP_CONFIG,
  )
  const server = parseFirebaseConfig(env.FIREBASE_CONFIG)

  const projectId =
    env.FIREBASE_PROJECT_ID ||
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    env.GOOGLE_CLOUD_PROJECT ||
    env.GCLOUD_PROJECT ||
    server?.projectId ||
    webapp?.projectId ||
    undefined

  const storageBucket =
    env.FIREBASE_STORAGE_BUCKET ||
    env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    server?.storageBucket ||
    webapp?.storageBucket ||
    undefined

  const client: FirebaseWebappConfig = {
    ...(webapp ?? {}),
    ...(env.NEXT_PUBLIC_FIREBASE_API_KEY || env.FIREBASE_API_KEY
      ? { apiKey: env.NEXT_PUBLIC_FIREBASE_API_KEY || env.FIREBASE_API_KEY }
      : {}),
    ...(env.NEXT_PUBLIC_FIREBASE_APP_ID || env.FIREBASE_APP_ID
      ? { appId: env.NEXT_PUBLIC_FIREBASE_APP_ID || env.FIREBASE_APP_ID }
      : {}),
    ...(env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || env.FIREBASE_AUTH_DOMAIN
      ? { authDomain: env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || env.FIREBASE_AUTH_DOMAIN }
      : {}),
    ...(env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID || env.FIREBASE_MEASUREMENT_ID
      ? { measurementId: env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID || env.FIREBASE_MEASUREMENT_ID }
      : {}),
    ...(env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || env.FIREBASE_MESSAGING_SENDER_ID
      ? {
          messagingSenderId:
            env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || env.FIREBASE_MESSAGING_SENDER_ID,
        }
      : {}),
    ...(projectId ? { projectId } : {}),
    ...(storageBucket ? { storageBucket } : {}),
  }

  return {
    client,
    projectId,
    storageBucket,
  }
}
