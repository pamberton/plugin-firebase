import type {
  AppHostingAvailability,
  AppHostingEnvEntry,
  AppHostingRunConfig,
  AppHostingYamlConfig,
} from './env.js'

export type AppHostingDatabaseMode = 'mongodb' | 'postgres'

export interface AppHostingFeaturesConfig {
  appCheck?: {
    allowDebugBypass?: boolean
    allowedAppIds?: string[]
    consume?: boolean
    enabled?: boolean
    headerName?: string
    protectFirebaseLogin?: boolean
    provider?: 'recaptcha-enterprise' | 'recaptcha-v3'
    siteKey?: string
  }
  auth?: {
    allowSSOSignup?: boolean
    authMode?: 'popup' | 'redirect'
    providers?: Array<'apple' | 'github' | 'google' | 'microsoft'>
    requireEmailVerified?: boolean
    usersCollectionSlug?: string
  }
  customClaims?: {
    claimFields?: string[]
    enabled?: boolean
    revokeTokensOnChange?: boolean
  }
  deviceTokens?: {
    enabled?: boolean
    slug?: string
  }
  firestoreProjections?: {
    collections?: string[]
    databaseId?: string
    publishedOnly?: boolean
    vectorSync?: boolean
  }
  jobs?: {
    allowedServiceAccounts?: string[]
    audience?: string
    cloudTaskQueue?: string
    cronSecretName?: string
  }
  mediaCallback?: {
    allowedCollections?: string[]
    enabled?: boolean
    secretName?: string
  }
  remoteConfig?: {
    globals?: string[]
    templateType?: 'client' | 'server'
  }
  storage?: {
    acl?: 'private' | 'publicRead'
    bucket?: string
    cacheControl?: string
    cdnUrl?: string
    signedUrls?: boolean
  }
}

export interface AppHostingBuildOptimizationsConfig {
  /**
   * Disable Next.js telemetry during Cloud Build (`NEXT_TELEMETRY_DISABLED: "1"`, `availability: [BUILD]`).
   */
  disableNextTelemetry?: boolean
  /**
   * Disable Turborepo throwaway local cache archive writes and telemetry during Cloud Build
   * (`TURBO_CACHE: "local:"` and `TURBO_TELEMETRY_DISABLED: "1"`, `availability: [BUILD]`).
   */
  turborepo?: boolean
}

export interface DefineAppHostingConfigOptions {
  buildOptimizations?: AppHostingBuildOptimizationsConfig
  database?: AppHostingDatabaseMode
  emulator?: boolean
  env?: AppHostingEnvEntry[]
  features?: AppHostingFeaturesConfig
  projectId?: string
  region?: string
  runConfig?: AppHostingRunConfig
  secretName?: string
  serverUrl?: string
  useWebappConfigAutoInjection?: boolean
}

function upsertEnvEntry(map: Map<string, AppHostingEnvEntry>, entry: AppHostingEnvEntry): void {
  map.set(entry.variable, entry)
}

function needsQuoting(value: string): boolean {
  if (value === '') {
    return true
  }
  if (/^(?:true|false|null|yes|no|on|off)$/i.test(value)) {
    return true
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return true
  }
  return /[:#[\]{}&*!|>'"%@`\n\r]|^\s|\s$/.test(value)
}

function formatYamlScalar(value: string): string {
  if (!needsQuoting(value)) {
    return value
  }
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Builds a structured `AppHostingYamlConfig` with typed environment definitions for all
 * `@pamberton/plugin-firebase` capabilities.
 */
export function defineAppHostingConfig(
  options: DefineAppHostingConfigOptions = {},
): AppHostingYamlConfig {
  const database = options.database ?? 'mongodb'
  const emulator = options.emulator ?? false
  const projectId = options.projectId || 'your-firebase-project-id'
  const entries = new Map<string, AppHostingEnvEntry>()

  const setVal = (
    variable: string,
    value: string,
    availability?: AppHostingAvailability[],
  ) => {
    upsertEnvEntry(entries, {
      ...(availability?.length ? { availability } : {}),
      value,
      variable,
    })
  }

  const setSecret = (
    variable: string,
    secret: string,
    availability?: AppHostingAvailability[],
  ) => {
    upsertEnvEntry(entries, {
      ...(availability?.length ? { availability } : {}),
      secret,
      variable,
    })
  }

  if (emulator) {
    if (database === 'postgres') {
      setVal('DATABASE_URL', 'postgresql://127.0.0.1:5432/payload')
    } else {
      setVal('DATABASE_URL', 'mongodb://127.0.0.1:27017/payload-firebase-dev')
    }
    setSecret('PAYLOAD_SECRET', options.secretName || 'PAYLOAD_SECRET')
    setVal('PAYLOAD_SECRET', 'dev-secret_key_change_me_in_production')
    setVal('FIREBASE_PROJECT_ID', projectId)
    setVal('NEXT_PUBLIC_FIREBASE_PROJECT_ID', projectId)
    setVal('FIREBASE_AUTH_EMULATOR_HOST', '127.0.0.1:9099')
    setVal('NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST', '127.0.0.1:9099')
    setVal('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080')
    setVal('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9199')
    setVal('USE_FIREBASE_EMULATOR', 'true')
  } else {
    if (database === 'postgres') {
      setSecret('DATABASE_URL', 'DATABASE_URL', ['BUILD', 'RUNTIME'])
    } else {
      setSecret('DATABASE_URL', 'DATABASE_URL', ['BUILD'])
      setSecret('DATABASE_URL_OIDC', 'DATABASE_URL_OIDC', ['RUNTIME'])
    }
    setSecret('PAYLOAD_SECRET', options.secretName || 'PAYLOAD_SECRET', ['BUILD', 'RUNTIME'])
    setVal('FIREBASE_PROJECT_ID', projectId, ['BUILD', 'RUNTIME'])
    if (!options.useWebappConfigAutoInjection) {
      setVal('NEXT_PUBLIC_FIREBASE_PROJECT_ID', projectId, ['BUILD', 'RUNTIME'])
      setVal('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', `${projectId}.firebaseapp.com`, ['BUILD', 'RUNTIME'])
      setVal('NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET', `${projectId}.firebasestorage.app`, [
        'BUILD',
        'RUNTIME',
      ])
    }
    if (options.buildOptimizations?.turborepo) {
      setVal('TURBO_CACHE', 'local:', ['BUILD'])
      setVal('TURBO_TELEMETRY_DISABLED', '1', ['BUILD'])
    }
    if (options.buildOptimizations?.disableNextTelemetry) {
      setVal('NEXT_TELEMETRY_DISABLED', '1', ['BUILD'])
    }
  }

  if (options.serverUrl) {
    setVal('SERVER_URL', options.serverUrl, ['BUILD', 'RUNTIME'])
  }

  const f = options.features
  if (f?.auth) {
    if (f.auth.allowSSOSignup !== undefined) {
      setVal('FIREBASE_ALLOW_SSO_SIGNUP', String(f.auth.allowSSOSignup))
    }
    if (f.auth.requireEmailVerified !== undefined) {
      setVal('FIREBASE_REQUIRE_EMAIL_VERIFIED', String(f.auth.requireEmailVerified))
    }
    if (f.auth.usersCollectionSlug) {
      setVal('FIREBASE_USERS_COLLECTION_SLUG', f.auth.usersCollectionSlug)
      setVal('NEXT_PUBLIC_FIREBASE_USERS_COLLECTION_SLUG', f.auth.usersCollectionSlug)
    }
    if (f.auth.providers?.length) {
      setVal('NEXT_PUBLIC_FIREBASE_SSO_PROVIDERS', f.auth.providers.join(','), ['BUILD', 'RUNTIME'])
    }
    if (f.auth.authMode) {
      setVal('NEXT_PUBLIC_FIREBASE_AUTH_MODE', f.auth.authMode, ['BUILD', 'RUNTIME'])
    }
  }

  if (f?.customClaims) {
    if (f.customClaims.enabled !== undefined) {
      setVal('FIREBASE_CUSTOM_CLAIMS_ENABLED', String(f.customClaims.enabled))
    }
    if (f.customClaims.claimFields?.length) {
      setVal('FIREBASE_CUSTOM_CLAIMS_FIELDS', f.customClaims.claimFields.join(','))
    }
    if (f.customClaims.revokeTokensOnChange !== undefined) {
      setVal('FIREBASE_CUSTOM_CLAIMS_REVOKE_ON_CHANGE', String(f.customClaims.revokeTokensOnChange))
    }
  }

  if (f?.storage) {
    if (f.storage.bucket) {
      setVal('FIREBASE_STORAGE_BUCKET', f.storage.bucket, ['BUILD', 'RUNTIME'])
    }
    if (f.storage.acl) {
      setVal('FIREBASE_STORAGE_ACL', f.storage.acl)
    }
    if (f.storage.signedUrls !== undefined) {
      setVal('FIREBASE_STORAGE_SIGNED_URLS', String(f.storage.signedUrls))
    }
    if (f.storage.cdnUrl) {
      setVal('FIREBASE_STORAGE_CDN_URL', f.storage.cdnUrl)
    }
    if (f.storage.cacheControl) {
      setVal('FIREBASE_STORAGE_CACHE_CONTROL', f.storage.cacheControl)
    }
  }

  if (f?.appCheck) {
    if (f.appCheck.enabled !== undefined) {
      setVal('FIREBASE_APP_CHECK_ENABLED', String(f.appCheck.enabled))
    }
    if (f.appCheck.protectFirebaseLogin !== undefined) {
      setVal('FIREBASE_APP_CHECK_PROTECT_LOGIN', String(f.appCheck.protectFirebaseLogin))
    }
    if (f.appCheck.consume !== undefined) {
      setVal('FIREBASE_APP_CHECK_CONSUME', String(f.appCheck.consume))
    }
    if (f.appCheck.allowedAppIds?.length) {
      setVal('FIREBASE_APP_CHECK_ALLOWED_APP_IDS', f.appCheck.allowedAppIds.join(','))
    }
    if (f.appCheck.headerName) {
      setVal('FIREBASE_APP_CHECK_HEADER_NAME', f.appCheck.headerName)
    }
    if (f.appCheck.allowDebugBypass !== undefined) {
      setVal('FIREBASE_APP_CHECK_ALLOW_DEBUG_BYPASS', String(f.appCheck.allowDebugBypass))
    }
    if (f.appCheck.siteKey) {
      setVal('NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY', f.appCheck.siteKey, ['BUILD', 'RUNTIME'])
    }
    if (f.appCheck.provider) {
      setVal('NEXT_PUBLIC_FIREBASE_APPCHECK_PROVIDER', f.appCheck.provider, ['BUILD', 'RUNTIME'])
    }
  }

  if (f?.jobs) {
    if (f.jobs.audience) {
      setVal('FIREBASE_JOBS_OIDC_AUDIENCE', f.jobs.audience, ['RUNTIME'])
    }
    if (f.jobs.allowedServiceAccounts?.length) {
      setVal('FIREBASE_JOBS_ALLOWED_SERVICE_ACCOUNTS', f.jobs.allowedServiceAccounts.join(','), [
        'RUNTIME',
      ])
    }
    if (f.jobs.cloudTaskQueue) {
      setVal('FIREBASE_CLOUD_TASK_QUEUE', f.jobs.cloudTaskQueue, ['RUNTIME'])
    }
    if (f.jobs.cronSecretName) {
      if (emulator) {
        setVal('CRON_SECRET', 'local-dev-cron-secret')
      } else {
        setSecret('CRON_SECRET', f.jobs.cronSecretName, ['RUNTIME'])
      }
    }
  }

  if (f?.mediaCallback) {
    if (f.mediaCallback.enabled !== undefined) {
      setVal('FIREBASE_MEDIA_CALLBACK_ENABLED', String(f.mediaCallback.enabled))
    }
    if (f.mediaCallback.allowedCollections?.length) {
      setVal('FIREBASE_MEDIA_CALLBACK_COLLECTIONS', f.mediaCallback.allowedCollections.join(','))
    }
    if (f.mediaCallback.secretName) {
      if (emulator) {
        setVal('FIREBASE_MEDIA_WEBHOOK_SECRET', 'local-dev-media-webhook-secret')
      } else {
        setSecret('FIREBASE_MEDIA_WEBHOOK_SECRET', f.mediaCallback.secretName, ['RUNTIME'])
      }
    }
  }

  if (f?.deviceTokens) {
    if (f.deviceTokens.enabled !== undefined) {
      setVal('FIREBASE_DEVICE_TOKENS_ENABLED', String(f.deviceTokens.enabled))
    }
    if (f.deviceTokens.slug) {
      setVal('FIREBASE_DEVICE_TOKENS_SLUG', f.deviceTokens.slug)
    }
  }

  if (f?.remoteConfig) {
    if (f.remoteConfig.globals?.length) {
      setVal('FIREBASE_REMOTE_CONFIG_GLOBALS', f.remoteConfig.globals.join(','))
    }
    if (f.remoteConfig.templateType) {
      setVal('FIREBASE_REMOTE_CONFIG_TEMPLATE_TYPE', f.remoteConfig.templateType)
    }
  }

  if (f?.firestoreProjections) {
    if (f.firestoreProjections.collections?.length) {
      setVal('FIREBASE_FIRESTORE_PROJECTIONS', f.firestoreProjections.collections.join(','))
    }
    if (f.firestoreProjections.databaseId) {
      setVal('FIREBASE_FIRESTORE_PROJECTIONS_DATABASE_ID', f.firestoreProjections.databaseId)
    }
    if (f.firestoreProjections.publishedOnly !== undefined) {
      setVal(
        'FIREBASE_FIRESTORE_PROJECTIONS_PUBLISHED_ONLY',
        String(f.firestoreProjections.publishedOnly),
      )
    }
    if (f.firestoreProjections.vectorSync !== undefined) {
      setVal('FIREBASE_VECTOR_SYNC_ENABLED', String(f.firestoreProjections.vectorSync))
    }
  }

  for (const customEntry of options.env ?? []) {
    upsertEnvEntry(entries, customEntry)
  }

  return {
    env: Array.from(entries.values()),
    runConfig: options.runConfig ?? { minInstances: 0 },
  }
}

const DEFINE_ONLY_OPTION_KEYS = [
  'buildOptimizations',
  'database',
  'emulator',
  'features',
  'projectId',
  'region',
  'secretName',
  'serverUrl',
  'useWebappConfigAutoInjection',
] as const

/**
 * Serializes a `DefineAppHostingConfigOptions` or `AppHostingYamlConfig` object into
 * a formatted `apphosting.yaml` string.
 */
export function generateAppHostingYaml(
  configOrOptions: AppHostingYamlConfig | DefineAppHostingConfigOptions = {},
): string {
  const hasDefineOnlyOption = DEFINE_ONLY_OPTION_KEYS.some((key) => key in configOrOptions)
  const isAlreadyConfig =
    !hasDefineOnlyOption &&
    ('runConfig' in configOrOptions || Array.isArray(configOrOptions.env))

  const config: AppHostingYamlConfig = isAlreadyConfig
    ? (configOrOptions as AppHostingYamlConfig)
    : defineAppHostingConfig(configOrOptions as DefineAppHostingConfigOptions)

  const lines: string[] = [
    '# Settings for Backend (on Cloud Run)',
    '# See https://firebase.google.com/docs/app-hosting/configure',
  ]

  if (config.runConfig && Object.keys(config.runConfig).length > 0) {
    lines.push('runConfig:')
    for (const [key, val] of Object.entries(config.runConfig)) {
      if (val !== undefined) {
        lines.push(`  ${key}: ${val}`)
      }
    }
    lines.push('')
  }

  if (config.env?.length) {
    lines.push('env:')
    for (const entry of config.env) {
      lines.push(`  - variable: ${entry.variable}`)
      if (entry.secret) {
        lines.push(`    secret: ${formatYamlScalar(entry.secret)}`)
      } else if (entry.value !== undefined) {
        lines.push(`    value: ${formatYamlScalar(entry.value)}`)
      }
      if (entry.availability?.length) {
        lines.push('    availability:')
        for (const av of entry.availability) {
          lines.push(`      - ${av}`)
        }
      }
    }
  }

  return `${lines.join('\n')}\n`
}
