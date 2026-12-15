export type {
  InitAppCheckOptions,
} from '../app-check/client.js'
export type {
  AppCheckMiddlewareOptions,
  AppCheckVerifyOptions,
  AppCheckVerifyResult,
} from '../app-check/verifyAppCheck.js'
export type {
  AppHostingAvailability,
  AppHostingBuildOptimizationOptions,
  AppHostingBuildOptimizationsConfig,
  AppHostingDatabaseMode,
  AppHostingEnvEntry,
  AppHostingFeaturesConfig,
  AppHostingRunConfig,
  AppHostingYamlConfig,
  DefineAppHostingConfigOptions,
  FirebaseServerConfig,
  FirebaseWebappConfig,
  LoadAppHostingEnvOptions,
  LoadAppHostingEnvResult,
  NextConfigLike,
  PruneAppHostingBuildOptions,
  PruneAppHostingBuildResult,
  ResolvedFirebaseEnv,
  WithFirebaseAppHostingOptions,
} from '../apphosting/index.js'
export type { CustomClaimsSyncOptions } from '../auth/customClaims.js'
export type { AuthStrategy, FirebaseStrategyOptions } from '../auth/firebaseStrategy.js'
export type {
  DecodedFirebaseToken,
  ResolvedFirebaseUserResult,
  ResolveFirebaseUserOptions,
} from '../auth/resolveFirebaseUser.js'
export type { FirebaseUserData } from '../collections/Users/hooks/syncWithFirebase.js'
export type { BeforeLoginProps, SSOProvider } from '../components/BeforeLogin.js'
export type { DatabasePhase } from '../db/helpers.js'
export type { FirebaseDbOptions } from '../db/withFirebaseDb.js'
export type {
  FirebasePostgresDbOptions,
  SqlConnectIsolationOptions,
} from '../db/withFirebasePostgresDb.js'
export type { FirebaseEndpointOptions } from '../endpoints/firebaseLogin.js'
export type {
  FirestoreProjectionHooks,
  FirestoreProjectionOptions,
  FirestoreVectorValue,
  NearestVectorMatch,
  QueryNearestVectorsOptions,
  VectorSyncHooks,
  VectorSyncOptions,
} from '../firestore/index.js'
export type {
  CloudVisionModeratorOptions,
  ImageResizeProcessorOptions,
  ImageResizeResult,
  ImageResizeVariantResult,
  ImageVariant,
  MediaCallbackEndpointOptions,
  MediaCallbackPayload,
  MediaModerationProcessorOptions,
  MediaModerationResult,
  MediaWebhookModeration,
  MediaWebhookVariant,
  MediaWebhookVerifyOptions,
  ModerationCategory,
  ModerationLikelihood,
  ModeratorFn,
  PostSignedMediaWebhookOptions,
  SafeSearchScores,
  StorageObjectFinalizedEvent,
  StorageObjectMetadata,
  UploadProcessingHookOptions,
  UploadProcessingHookPayload,
} from '../functions/index.js'
export type { FirebaseAppCheckPluginConfig, FirebasePluginConfig } from '../index.js'
export type {
  CloudSchedulerAccessOptions,
  CloudSchedulerAccessRequest,
  CloudTaskOutput,
  CloudTaskPayloadTaskOptions,
  EnqueueFirebaseTaskConfig,
  FirebaseJobsOptions,
} from '../jobs/index.js'
export type { CronAccessOptions, GcpLoggerOptions } from '../logging/index.js'
export type {
  DeviceTokensCollectionOptions,
  MulticastFailure,
  SendMulticastOptions,
  SendMulticastResult,
  SendPushTaskInput,
  SendPushTaskOptions,
  SendPushTaskOutput,
  SendTopicOptions,
  TopicManagementOptions,
  TopicManagementResult,
} from '../messaging/index.js'
export type {
  MappedRemoteConfigValue,
  RemoteConfigGlobalOptions,
  RemoteConfigServerCache,
  RemoteConfigServerCacheOptions,
  RemoteConfigServerCacheStats,
  RemoteConfigTemplateType,
} from '../remote-config/index.js'
export type {
  FirebaseStorageAdapterOptions,
  FirebaseStoragePluginOptions,
  SignedUploadUrlOptions,
} from '../storage/index.js'
