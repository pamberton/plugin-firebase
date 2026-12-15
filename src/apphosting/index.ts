export {
  type AppHostingBuildOptimizationsConfig,
  type AppHostingDatabaseMode,
  type AppHostingFeaturesConfig,
  defineAppHostingConfig,
  type DefineAppHostingConfigOptions,
  generateAppHostingYaml,
} from './config.js'
export {
  type AppHostingAvailability,
  type AppHostingEnvEntry,
  type AppHostingRunConfig,
  type AppHostingYamlConfig,
  type FirebaseServerConfig,
  type FirebaseWebappConfig,
  loadAppHostingEnv,
  type LoadAppHostingEnvOptions,
  type LoadAppHostingEnvResult,
  parseAppHostingYaml,
  parseFirebaseConfig,
  parseFirebaseWebappConfig,
  type ResolvedFirebaseEnv,
  resolveFirebaseEnv,
} from './env.js'
export {
  type AppHostingBuildOptimizationOptions,
  type NextConfigLike,
  withFirebaseAppHosting,
  type WithFirebaseAppHostingOptions,
} from './next.js'
export {
  APP_HOSTING_PASSTHROUGH_ENV,
  isAppHostingBuild,
  pruneAppHostingBuild,
  type PruneAppHostingBuildOptions,
  type PruneAppHostingBuildResult,
  shouldPruneAppHostingBuild,
} from './prune.js'
