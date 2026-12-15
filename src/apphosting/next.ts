import { loadAppHostingEnv, parseFirebaseWebappConfig } from './env.js'
import { isAppHostingBuild } from './prune.js'

export interface AppHostingBuildOptimizationOptions {
  /**
   * Disable Turbopack's persistent filesystem build cache (`experimental.turbopackFileSystemCacheForBuild: false`)
   * on ephemeral Firebase App Hosting builders. Defaults to `true` when `FIREBASE_APP_HOSTING=1`.
   */
  disableTurbopackFsCache?: boolean
  /**
   * Skip duplicate `tsc` type-checking inside `next build` (`typescript.ignoreBuildErrors: true`)
   * when running in Firebase App Hosting (`FIREBASE_APP_HOSTING=1`). Defaults to `true`.
   */
  skipTypeCheck?: boolean
}

export interface WithFirebaseAppHostingOptions {
  /**
   * Directory to search for `apphosting.yaml` / `apphosting.emulator.yaml`. Defaults to `process.cwd()`.
   */
  cwd?: string
  /**
   * Automatically map App Hosting's `FIREBASE_WEBAPP_CONFIG` JSON fields into `NEXT_PUBLIC_FIREBASE_*`
   * inside `nextConfig.env` when not already set. Defaults to `true`.
   */
  injectWebappConfig?: boolean
  /**
   * Load `apphosting.yaml` and `apphosting.emulator.yaml` into `process.env` during non-production builds/dev.
   * Defaults to `true`.
   */
  loadLocalYaml?: boolean
  /**
   * Apply Firebase App Hosting build optimizations (skip duplicate Next.js TypeScript check and disable
   * throwaway Turbopack filesystem build cache) strictly when `FIREBASE_APP_HOSTING === '1'`. Defaults to `true`.
   */
  optimizeBuild?: AppHostingBuildOptimizationOptions | boolean
  /**
   * Additional `process.env` variable names to forward into Next.js `env` config.
   */
  passthroughEnv?: string[]
  /**
   * Override list of YAML files loaded when `loadLocalYaml` is enabled.
   */
  yamlFiles?: string[]
}

export interface NextConfigLike {
  [key: string]: unknown
  env?: Record<string, string | undefined>
  experimental?: Record<string, unknown>
  typescript?: {
    [key: string]: unknown
    ignoreBuildErrors?: boolean
  }
}

/**
 * Wraps a Next.js configuration for Firebase App Hosting:
 * 1. Hydrates `process.env` from `apphosting.yaml` + `apphosting.emulator.yaml` in local development.
 * 2. Maps App Hosting's injected `FIREBASE_WEBAPP_CONFIG` JSON into `NEXT_PUBLIC_FIREBASE_*` client env vars.
 * 3. Forwards any `NEXT_PUBLIC_*` keys defined in loaded App Hosting YAML files or `passthroughEnv`.
 * 4. When `FIREBASE_APP_HOSTING === '1'`, disables throwaway Turbopack FS build cache and duplicate `tsc`.
 */
export function withFirebaseAppHosting<T extends NextConfigLike>(
  nextConfig: T = {} as T,
  options: WithFirebaseAppHostingOptions = {},
): { env?: Record<string, string> } & Pick<NextConfigLike, 'experimental' | 'typescript'> & T {
  const shouldLoadYaml =
    options.loadLocalYaml ??
    (process.env.NODE_ENV !== 'production' && !process.env.FIREBASE_APP_HOSTING)

  let loadedYamlEnvKeys: string[] = []
  if (shouldLoadYaml) {
    const result = loadAppHostingEnv({
      cwd: options.cwd,
      files: options.yamlFiles,
    })
    loadedYamlEnvKeys = (result.parsed.env ?? [])
      .map((entry) => entry.variable)
      .filter((key) => key.startsWith('NEXT_PUBLIC_'))
  }

  const nextEnv: Record<string, string | undefined> = {
    ...(nextConfig.env ?? {}),
  }

  if (options.injectWebappConfig !== false) {
    const webappRaw =
      process.env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG || process.env.FIREBASE_WEBAPP_CONFIG
    const webapp = parseFirebaseWebappConfig(webappRaw)

    if (webapp) {
      const mapping: Array<[string, string | undefined]> = [
        ['NEXT_PUBLIC_FIREBASE_API_KEY', webapp.apiKey],
        ['NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', webapp.authDomain],
        ['NEXT_PUBLIC_FIREBASE_PROJECT_ID', webapp.projectId],
        ['NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET', webapp.storageBucket],
        ['NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID', webapp.messagingSenderId],
        ['NEXT_PUBLIC_FIREBASE_APP_ID', webapp.appId],
        ['NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID', webapp.measurementId],
      ]

      for (const [envKey, val] of mapping) {
        if (val && !process.env[envKey] && !nextEnv[envKey]) {
          nextEnv[envKey] = val
        }
      }

      if (
        webappRaw &&
        !process.env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG &&
        !nextEnv.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG
      ) {
        nextEnv.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG = webappRaw
      }
    }
  }

  for (const key of [...loadedYamlEnvKeys, ...(options.passthroughEnv ?? [])]) {
    const val = process.env[key]
    if (val !== undefined && nextEnv[key] === undefined) {
      nextEnv[key] = val
    }
  }

  const cleanedEnv: Record<string, string> = {}
  for (const [key, val] of Object.entries(nextEnv)) {
    if (typeof val === 'string') {
      cleanedEnv[key] = val
    }
  }

  let nextTypescript = nextConfig.typescript
  let nextExperimental = nextConfig.experimental

  if (isAppHostingBuild() && options.optimizeBuild !== false) {
    const optimizeOptions = typeof options.optimizeBuild === 'object' ? options.optimizeBuild : {}
    const disableTurbopackFsCache = optimizeOptions.disableTurbopackFsCache ?? true
    const skipTypeCheck = optimizeOptions.skipTypeCheck ?? true

    if (skipTypeCheck && nextConfig.typescript?.ignoreBuildErrors === undefined) {
      nextTypescript = {
        ...(nextConfig.typescript ?? {}),
        ignoreBuildErrors: true,
      }
    }

    if (
      disableTurbopackFsCache &&
      nextConfig.experimental?.turbopackFileSystemCacheForBuild === undefined
    ) {
      nextExperimental = {
        ...(nextConfig.experimental ?? {}),
        turbopackFileSystemCacheForBuild: false,
      }
    }
  }

  return {
    ...nextConfig,
    ...(Object.keys(cleanedEnv).length > 0 ? { env: cleanedEnv } : {}),
    ...(nextExperimental !== undefined ? { experimental: nextExperimental } : {}),
    ...(nextTypescript !== undefined ? { typescript: nextTypescript } : {}),
  } as { env?: Record<string, string> } & Pick<NextConfigLike, 'experimental' | 'typescript'> & T
}
