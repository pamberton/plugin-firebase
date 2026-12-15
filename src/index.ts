/* eslint-disable no-console */
import type { CollectionConfig, Endpoint, Field, GlobalConfig, Plugin, TaskConfig } from 'payload'

import { definePlugin } from 'payload'
import { fieldAffectsData, flattenTopLevelFields } from 'payload/shared'

import { type AppCheckVerifyOptions, withAppCheck } from './app-check/verifyAppCheck.js'
import {
  createCustomClaimsSyncHook,
  createCustomClaimsValidationHook,
  type CustomClaimsSyncOptions,
} from './auth/customClaims.js'
import { type AuthStrategy, createFirebaseStrategy } from './auth/firebaseStrategy.js'
import { afterUserDelete, beforeUserChange } from './collections/Users/hooks/syncWithFirebase.js'
import { firebaseLoginEndpoint } from './endpoints/firebaseLogin.js'
import {
  createFirestoreProjectionHooks,
  type FirestoreProjectionOptions,
} from './firestore/projection.js'
import {
  createMediaCallbackEndpoint,
  type MediaCallbackEndpointOptions,
} from './functions/webhook.js'
import {
  createDeviceTokensCollection,
  type DeviceTokensCollectionOptions,
} from './messaging/collections.js'
import { createSendPushNotificationTask } from './messaging/task.js'
import {
  createRemoteConfigGlobalHook,
  type RemoteConfigGlobalOptions,
} from './remote-config/syncGlobal.js'

export type FirebaseAppCheckPluginConfig = {
  /**
   * Enable Firebase App Check enforcement on plugin endpoints.
   */
  enabled?: boolean
  /**
   * Protect `/firebase-login` with `withAppCheck`. Defaults to `true` when `enabled` is `true`.
   */
  protectFirebaseLogin?: boolean
} & AppCheckVerifyOptions

export type FirebasePluginConfig = {
  /**
   * Set to true to allow user registration via SSO when logging in with a new email/firebaseUID.
   * Defaults to false.
   */
  allowSSOSignup?: boolean
  /**
   * Optional Firebase App Check verification settings for plugin endpoints (e.g. `/firebase-login`).
   */
  appCheck?: FirebaseAppCheckPluginConfig
  /**
   * Optional Firebase Auth Custom Claims RBAC synchronization hook attached to the users collection.
   */
  customClaims?: CustomClaimsSyncOptions
  /**
   * Register the `device-tokens` collection and `firebase-send-push` Payload job task for FCM.
   */
  deviceTokens?: boolean | DeviceTokensCollectionOptions
  /**
   * Set to true to disable plugin hooks and auth strategies while preserving schema.
   */
  disabled?: boolean
  /**
   * Optional map of Payload collection slugs to Cloud Firestore CQRS projection options.
   */
  firestoreProjections?: Record<string, FirestoreProjectionOptions>
  /**
   * Optional signed webhook endpoint (`POST /api/firebase/media-callback`) for Gen 2 media functions.
   */
  mediaCallback?: MediaCallbackEndpointOptions
  /**
   * The package specifier name used in Payload importMap. Defaults to '@pamberton/plugin-firebase'.
   */
  packageName?: string
  /**
   * Optional map of Payload global slugs to Firebase Remote Config sync options.
   */
  remoteConfigGlobals?: Record<string, RemoteConfigGlobalOptions>
  /**
   * Require Firebase ID token email_verified claim to be true before linking accounts by email or auto-provisioning SSO users.
   * Defaults to true.
   */
  requireEmailVerified?: boolean
  /**
   * The slug of the collection representing users. Defaults to 'users'.
   */
  usersCollectionSlug?: string
}

const parseEnvBool = (value: string | undefined): boolean | undefined => {
  if (value === 'true' || value === '1') {
    return true
  }
  if (value === 'false' || value === '0') {
    return false
  }
  return undefined
}

const parseEnvList = (value: string | undefined): string[] | undefined => {
  if (!value) {
    return undefined
  }
  const list = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return list.length > 0 ? list : undefined
}

const resolveAppCheckFromEnv = (): FirebaseAppCheckPluginConfig | undefined => {
  if (parseEnvBool(process.env.FIREBASE_APP_CHECK_ENABLED) !== true) {
    return undefined
  }
  const protectFirebaseLogin = parseEnvBool(process.env.FIREBASE_APP_CHECK_PROTECT_LOGIN)
  const consume = parseEnvBool(process.env.FIREBASE_APP_CHECK_CONSUME)
  const allowDebugBypass = parseEnvBool(process.env.FIREBASE_APP_CHECK_ALLOW_DEBUG_BYPASS)
  const allowedAppIds = parseEnvList(process.env.FIREBASE_APP_CHECK_ALLOWED_APP_IDS)
  const headerName = process.env.FIREBASE_APP_CHECK_HEADER_NAME || undefined
  return {
    enabled: true,
    ...(allowDebugBypass !== undefined ? { allowDebugBypass } : {}),
    ...(allowedAppIds ? { allowedAppIds } : {}),
    ...(consume !== undefined ? { consume } : {}),
    ...(headerName ? { headerName } : {}),
    ...(protectFirebaseLogin !== undefined ? { protectFirebaseLogin } : {}),
  }
}

const resolveCustomClaimsFromEnv = (): CustomClaimsSyncOptions | undefined => {
  const enabled = parseEnvBool(process.env.FIREBASE_CUSTOM_CLAIMS_ENABLED)
  const claimFields = parseEnvList(process.env.FIREBASE_CUSTOM_CLAIMS_FIELDS)
  if (enabled === false) {
    return undefined
  }
  if (enabled !== true && !claimFields) {
    return undefined
  }
  const revokeTokensOnChange = parseEnvBool(process.env.FIREBASE_CUSTOM_CLAIMS_REVOKE_ON_CHANGE)
  return {
    ...(claimFields ? { claimFields } : {}),
    ...(revokeTokensOnChange !== undefined ? { revokeTokensOnChange } : {}),
  }
}

const resolveDeviceTokensFromEnv = (): boolean | DeviceTokensCollectionOptions | undefined => {
  const enabled = parseEnvBool(process.env.FIREBASE_DEVICE_TOKENS_ENABLED)
  const slug = process.env.FIREBASE_DEVICE_TOKENS_SLUG || undefined
  if (enabled === false) {
    return undefined
  }
  if (enabled !== true && !slug) {
    return undefined
  }
  return slug ? { slug } : true
}

const resolveMediaCallbackFromEnv = (): MediaCallbackEndpointOptions | undefined => {
  const enabled = parseEnvBool(process.env.FIREBASE_MEDIA_CALLBACK_ENABLED)
  if (enabled === false) {
    return undefined
  }
  const allowedCollections = parseEnvList(process.env.FIREBASE_MEDIA_CALLBACK_COLLECTIONS)
  if (enabled !== true && !allowedCollections) {
    return undefined
  }
  return {
    ...(allowedCollections ? { allowedCollections } : {}),
  }
}

const resolveFirestoreProjectionsFromEnv = ():
  | Record<string, FirestoreProjectionOptions>
  | undefined => {
  const slugs = parseEnvList(process.env.FIREBASE_FIRESTORE_PROJECTIONS)
  if (!slugs) {
    return undefined
  }
  const databaseId = process.env.FIREBASE_FIRESTORE_PROJECTIONS_DATABASE_ID || undefined
  const publishedOnly = parseEnvBool(process.env.FIREBASE_FIRESTORE_PROJECTIONS_PUBLISHED_ONLY)
  const result: Record<string, FirestoreProjectionOptions> = {}
  for (const slug of slugs) {
    result[slug] = {
      ...(databaseId ? { databaseId } : {}),
      ...(publishedOnly !== undefined ? { publishedOnly } : {}),
    }
  }
  return result
}

const resolveRemoteConfigGlobalsFromEnv = (): Record<string, RemoteConfigGlobalOptions> | undefined => {
  const slugs = parseEnvList(process.env.FIREBASE_REMOTE_CONFIG_GLOBALS)
  if (!slugs) {
    return undefined
  }
  const rawType = process.env.FIREBASE_REMOTE_CONFIG_TEMPLATE_TYPE
  const templateType = rawType === 'client' || rawType === 'server' ? rawType : undefined
  const result: Record<string, RemoteConfigGlobalOptions> = {}
  for (const slug of slugs) {
    result[slug] = {
      ...(templateType ? { templateType } : {}),
    }
  }
  return result
}

const baseFirebasePlugin = definePlugin<FirebasePluginConfig>({
  slug: 'plugin-firebase',
  order: 10,
  plugin: ({
    allowSSOSignup: optAllowSSOSignup,
    appCheck: optAppCheck,
    config,
    customClaims: optCustomClaims,
    deviceTokens: optDeviceTokens,
    disabled: optDisabled,
    firestoreProjections: optFirestoreProjections,
    mediaCallback: optMediaCallback,
    packageName: optPackageName,
    plugins: _plugins,
    remoteConfigGlobals: optRemoteConfigGlobals,
    requireEmailVerified: optRequireEmailVerified,
    usersCollectionSlug: optUsersCollectionSlug,
  }) => {
    const appCheck = optAppCheck ?? resolveAppCheckFromEnv()
    const customClaims = optCustomClaims ?? resolveCustomClaimsFromEnv()
    const deviceTokens = optDeviceTokens ?? resolveDeviceTokensFromEnv()
    const firestoreProjections = optFirestoreProjections ?? resolveFirestoreProjectionsFromEnv()
    const mediaCallback = optMediaCallback ?? resolveMediaCallbackFromEnv()
    const remoteConfigGlobals = optRemoteConfigGlobals ?? resolveRemoteConfigGlobalsFromEnv()
    const userSlug =
      optUsersCollectionSlug ||
      process.env.FIREBASE_USERS_COLLECTION_SLUG ||
      config.admin?.user ||
      'users'

    const disabled =
      optDisabled ??
      (process.env.FIREBASE_PLUGIN_DISABLED === 'true' || process.env.FIREBASE_PLUGIN_DISABLED === '1')

    const allowSSOSignup =
      optAllowSSOSignup ??
      (process.env.FIREBASE_ALLOW_SSO_SIGNUP === 'true' || process.env.FIREBASE_ALLOW_SSO_SIGNUP === '1')

    const requireEmailVerified =
      optRequireEmailVerified ??
      (process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== 'false' &&
        process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED !== '0')

    const options = { allowSSOSignup, requireEmailVerified, usersCollectionSlug: userSlug }

    const incomingCollections = config.collections || []
    const hasUserCollection = incomingCollections.some(
      (collection: CollectionConfig) => collection.slug === userSlug,
    )
    if (!hasUserCollection) {
      console.warn(
        `[@pamberton/plugin-firebase] Collection with slug '${userSlug}' not found in Payload config. Firebase auth strategies and hooks will not be attached.`,
      )
    }

    const collections = incomingCollections.map((collection: CollectionConfig) => {
      const projectionOpts = !disabled ? firestoreProjections?.[collection.slug] : undefined

      if (collection.slug !== userSlug) {
        if (!projectionOpts) {
          return collection
        }
        const projectionHooks = createFirestoreProjectionHooks({
          collectionPath: collection.slug,
          ...projectionOpts,
        })
        const existingHooks = collection.hooks ? { ...collection.hooks } : {}
        return {
          ...collection,
          hooks: {
            ...existingHooks,
            afterChange: [...(existingHooks.afterChange || []), projectionHooks.afterChange],
            afterDelete: [...(existingHooks.afterDelete || []), projectionHooks.afterDelete],
          },
        }
      }

      const collectionFields = collection.fields || []
      const flattenedFields = flattenTopLevelFields(collectionFields)
      const hasField = flattenedFields.some(
        (field) => fieldAffectsData(field) && field.name === 'firebaseUID',
      )

      const fields: Field[] = hasField
        ? collectionFields
        : [
            ...collectionFields,
            {
              name: 'firebaseUID',
              type: 'text',
              access: {
                create: () => false,
                update: () => false,
              },
              admin: {
                position: 'sidebar',
                readOnly: true,
              },
              index: true,
              unique: true,
            },
          ]

      const admin = collection.admin ? { ...collection.admin } : {}
      if (admin.defaultColumns) {
        if (!admin.defaultColumns.includes('firebaseUID')) {
          admin.defaultColumns = [...admin.defaultColumns, 'firebaseUID']
        }
      } else {
        const defaultCols = ['email', 'firebaseUID']
        const hasNameField = flattenedFields.some(
          (field) => fieldAffectsData(field) && field.name === 'name',
        )
        if (hasNameField) {
          defaultCols.unshift('name')
        }
        admin.defaultColumns = defaultCols
      }

      if (disabled) {
        return {
          ...collection,
          admin,
          fields,
        }
      }

      // Add auth strategy
      const authConfig =
        typeof collection.auth === 'object' && collection.auth !== null
          ? { ...collection.auth }
          : {}
      const existingStrategies: AuthStrategy[] = Array.isArray(authConfig.strategies)
        ? [...(authConfig.strategies as AuthStrategy[])]
        : []

      if (!existingStrategies.some((s: AuthStrategy) => s.name === 'firebase')) {
        existingStrategies.push(createFirebaseStrategy(options))
      }
      authConfig.strategies = existingStrategies

      // Add sync hooks
      const hooks = collection.hooks ? { ...collection.hooks } : {}
      hooks.beforeChange = [
        ...(customClaims ? [createCustomClaimsValidationHook(customClaims)] : []),
        beforeUserChange,
        ...(hooks.beforeChange || []),
      ]
      hooks.afterDelete = [
        afterUserDelete,
        ...(hooks.afterDelete || []),
      ]
      if (customClaims) {
        hooks.afterChange = [
          ...(hooks.afterChange || []),
          createCustomClaimsSyncHook(customClaims),
        ]
      }
      if (projectionOpts) {
        const projectionHooks = createFirestoreProjectionHooks({
          collectionPath: collection.slug,
          ...projectionOpts,
        })
        hooks.afterChange = [...(hooks.afterChange || []), projectionHooks.afterChange]
        hooks.afterDelete = [...hooks.afterDelete || [], projectionHooks.afterDelete]
      }

      // Add collection endpoint
      const endpoints: Endpoint[] = collection.endpoints ? [...collection.endpoints] : []
      if (!endpoints.some((e: Endpoint) => e.path === '/firebase-login')) {
        const baseLoginHandler = firebaseLoginEndpoint(options)
        const loginHandler =
          appCheck?.enabled && appCheck.protectFirebaseLogin !== false
            ? withAppCheck(baseLoginHandler, appCheck)
            : baseLoginHandler
        endpoints.push({
          handler: loginHandler,
          method: 'post',
          path: '/firebase-login',
        })
      }

      return {
        ...collection,
        admin,
        auth: authConfig,
        endpoints,
        fields,
        hooks,
      }
    })

    if (disabled) {
      return {
        ...config,
        collections,
      }
    }

    // Optional device-tokens collection & push task registration
    let nextCollections = collections
    let nextJobs = config.jobs
    if (deviceTokens) {
      const deviceTokensOpts =
        typeof deviceTokens === 'object'
          ? { usersCollectionSlug: userSlug, ...deviceTokens }
          : { usersCollectionSlug: userSlug }
      const deviceTokensSlug = deviceTokensOpts.slug || 'device-tokens'
      if (!nextCollections.some((c: CollectionConfig) => c.slug === deviceTokensSlug)) {
        nextCollections = [...nextCollections, createDeviceTokensCollection(deviceTokensOpts)]
      }

      const existingTasks = Array.isArray(config.jobs?.tasks) ? [...config.jobs.tasks] : []
      if (!existingTasks.some((t: TaskConfig) => t.slug === 'firebase-send-push')) {
        existingTasks.push(createSendPushNotificationTask({ deviceTokensSlug }))
        nextJobs = {
          ...config.jobs,
          tasks: existingTasks,
        }
      }
    }

    // Optional Remote Config Global sync hooks
    const nextGlobals: GlobalConfig[] | undefined =
      remoteConfigGlobals && Array.isArray(config.globals)
        ? config.globals.map((globalConfig: GlobalConfig) => {
            const rcOpts = remoteConfigGlobals[globalConfig.slug]
            if (!rcOpts) {
              return globalConfig
            }
            const existingGlobalHooks = globalConfig.hooks ? { ...globalConfig.hooks } : {}
            return {
              ...globalConfig,
              hooks: {
                ...existingGlobalHooks,
                afterChange: [
                  ...(existingGlobalHooks.afterChange || []),
                  createRemoteConfigGlobalHook(rcOpts),
                ],
              },
            }
          })
        : config.globals

    // Optional signed media processing callback endpoint
    let nextEndpoints = config.endpoints
    if (mediaCallback) {
      const rootEndpoints: Endpoint[] = Array.isArray(config.endpoints) ? [...config.endpoints] : []
      if (!rootEndpoints.some((e: Endpoint) => e.path === '/firebase/media-callback')) {
        rootEndpoints.push({
          handler: createMediaCallbackEndpoint(mediaCallback),
          method: 'post',
          path: '/firebase/media-callback',
        })
      }
      nextEndpoints = rootEndpoints
    }

    // Add beforeLogin component to Admin config
    const admin = config.admin ? { ...config.admin } : {}
    const adminComponents = admin.components ? { ...admin.components } : {}
    const existingBeforeLogin = adminComponents.beforeLogin
    const beforeLogin = Array.isArray(existingBeforeLogin)
      ? [...existingBeforeLogin]
      : existingBeforeLogin
        ? [existingBeforeLogin]
        : []

    const packageName =
      optPackageName ||
      process.env.FIREBASE_PLUGIN_PACKAGE_NAME ||
      '@pamberton/plugin-firebase'
    const componentPath = `${packageName}/client#BeforeLogin`
    const customHeaderName =
      appCheck?.enabled && appCheck.protectFirebaseLogin !== false && appCheck.headerName
        ? appCheck.headerName
        : undefined
    const alreadyRegistered = beforeLogin.some((entry) =>
      typeof entry === 'string'
        ? entry === componentPath
        : Boolean(entry && typeof entry === 'object' && 'path' in entry && entry.path === componentPath),
    )
    if (!alreadyRegistered) {
      beforeLogin.push(
        customHeaderName
          ? {
              clientProps: {
                appCheckHeaderName: customHeaderName,
              },
              path: componentPath,
            }
          : componentPath,
      )
    }
    adminComponents.beforeLogin = beforeLogin
    admin.components = adminComponents

    return {
      ...config,
      admin,
      collections: nextCollections,
      ...(nextEndpoints !== undefined ? { endpoints: nextEndpoints } : {}),
      ...(nextGlobals !== undefined ? { globals: nextGlobals } : {}),
      ...(nextJobs !== undefined ? { jobs: nextJobs } : {}),
    }
  },
})

declare module 'payload' {
  interface RegisteredPlugins {
    'plugin-firebase': FirebasePluginConfig
  }
}

export const firebasePlugin = (pluginOptions: FirebasePluginConfig = {}): Plugin =>
  baseFirebasePlugin(pluginOptions)

export const firebase = firebasePlugin
export default firebasePlugin

export {
  type AppCheckMiddlewareOptions,
  type AppCheckVerifyOptions,
  type AppCheckVerifyResult,
  createAppCheckMiddleware,
  DEFAULT_APP_CHECK_HEADER,
  verifyAppCheckToken,
  withAppCheck,
} from './app-check/verifyAppCheck.js'
export {
  APP_HOSTING_PASSTHROUGH_ENV,
  type AppHostingAvailability,
  type AppHostingBuildOptimizationOptions,
  type AppHostingBuildOptimizationsConfig,
  type AppHostingDatabaseMode,
  type AppHostingEnvEntry,
  type AppHostingFeaturesConfig,
  type AppHostingRunConfig,
  type AppHostingYamlConfig,
  defineAppHostingConfig,
  type DefineAppHostingConfigOptions,
  type FirebaseServerConfig,
  type FirebaseWebappConfig,
  generateAppHostingYaml,
  isAppHostingBuild,
  loadAppHostingEnv,
  type LoadAppHostingEnvOptions,
  type LoadAppHostingEnvResult,
  type NextConfigLike,
  parseAppHostingYaml,
  parseFirebaseConfig,
  parseFirebaseWebappConfig,
  pruneAppHostingBuild,
  type PruneAppHostingBuildOptions,
  type PruneAppHostingBuildResult,
  type ResolvedFirebaseEnv,
  resolveFirebaseEnv,
  shouldPruneAppHostingBuild,
  withFirebaseAppHosting,
  type WithFirebaseAppHostingOptions,
} from './apphosting/index.js'
export {
  createCustomClaimsSyncHook,
  createCustomClaimsValidationHook,
  type CustomClaimsSyncOptions,
  MAX_CUSTOM_CLAIMS_BYTES,
  RESERVED_FIREBASE_CLAIMS,
  validateCustomClaims,
} from './auth/customClaims.js'
export { createFirebaseStrategy, firebaseStrategy } from './auth/firebaseStrategy.js'
export {
  type DecodedFirebaseToken,
  isUserLocked,
  type ResolvedFirebaseUserResult,
  resolveFirebaseUser,
  type ResolveFirebaseUserOptions,
} from './auth/resolveFirebaseUser.js'
export { afterUserDelete, beforeUserChange } from './collections/Users/hooks/syncWithFirebase.js'
export {
  assertFirestoreCompatibleQuery,
  findUnsupportedFirestoreOperators,
  UNSUPPORTED_FIRESTORE_MONGO_OPERATORS,
} from './db/firestoreGuard.js'
export {
  type DatabasePhase,
  getDatabasePhase,
  getDatabaseUrl,
  hasLiveDatabaseConfig,
  isDevEnvironment,
} from './db/helpers.js'
export { firebaseLoginEndpoint } from './endpoints/firebaseLogin.js'
export {
  createFirestoreProjectionHooks,
  createVectorSyncHooks,
  type FirestoreProjectionHooks,
  type FirestoreProjectionOptions,
  type FirestoreVectorValue,
  MAX_FIRESTORE_VECTOR_DIMENSIONS,
  type NearestVectorMatch,
  queryNearestVectors,
  type QueryNearestVectorsOptions,
  stripUndefinedDeep,
  toFirestoreVector,
  validateEmbeddingDimensions,
  type VectorSyncHooks,
  type VectorSyncOptions,
} from './firestore/index.js'
export {
  type CloudVisionModeratorOptions,
  createCloudVisionModerator,
  createImageResizeProcessor,
  createMediaCallbackEndpoint,
  createMediaModerationProcessor,
  createUploadProcessingHook,
  type ImageResizeProcessorOptions,
  type ImageResizeResult,
  type ImageResizeVariantResult,
  type ImageVariant,
  MEDIA_WEBHOOK_SIGNATURE_HEADER,
  MEDIA_WEBHOOK_TIMESTAMP_HEADER,
  type MediaCallbackEndpointOptions,
  type MediaCallbackPayload,
  type MediaModerationProcessorOptions,
  type MediaModerationResult,
  type MediaWebhookModeration,
  type MediaWebhookVariant,
  type MediaWebhookVerifyOptions,
  type ModerationCategory,
  type ModerationLikelihood,
  type ModeratorFn,
  postSignedMediaWebhook,
  type PostSignedMediaWebhookOptions,
  type SafeSearchScores,
  signMediaWebhookPayload,
  type StorageObjectFinalizedEvent,
  type StorageObjectMetadata,
  type UploadProcessingHookOptions,
  type UploadProcessingHookPayload,
  verifyMediaWebhookSignature,
} from './functions/index.js'
export {
  type CloudSchedulerAccessOptions,
  type CloudSchedulerAccessRequest,
  type CloudTaskOutput,
  type CloudTaskPayloadTaskOptions,
  createCloudSchedulerAccessHandler,
  createCloudTaskPayloadTask,
  enqueueFirebaseTask,
  type EnqueueFirebaseTaskConfig,
  type FirebaseJobsOptions,
  GOOGLE_ISSUERS,
  GOOGLE_JWKS_URI,
  isServerlessRuntime,
  withFirebaseJobs,
} from './jobs/index.js'
export { firebaseAdminApp } from './lib/firebase-admin.js'
export {
  createCronAccessHandler,
  createGcpLogger,
  type CronAccessOptions,
  type GcpLoggerOptions,
} from './logging/index.js'
export {
  createDeviceTokensCollection,
  createSendPushNotificationTask,
  type DeviceTokensCollectionOptions,
  FCM_MULTICAST_LIMIT,
  FCM_TOPIC_MANAGEMENT_LIMIT,
  type MulticastFailure,
  PERMANENTLY_INVALID_FCM_CODES,
  sendMulticastChunked,
  type SendMulticastOptions,
  type SendMulticastResult,
  type SendPushTaskInput,
  type SendPushTaskOptions,
  type SendPushTaskOutput,
  sendTopicNotification,
  type SendTopicOptions,
  subscribeTokensToTopic,
  type TopicManagementOptions,
  type TopicManagementResult,
  unsubscribeTokensFromTopic,
} from './messaging/index.js'
export {
  createRemoteConfigGlobalHook,
  createRemoteConfigServerCache,
  type MappedRemoteConfigValue,
  type RemoteConfigGlobalOptions,
  type RemoteConfigServerCache,
  type RemoteConfigServerCacheOptions,
  type RemoteConfigServerCacheStats,
  type RemoteConfigTemplateType,
  toRemoteConfigParameterValue,
} from './remote-config/index.js'
