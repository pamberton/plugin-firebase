import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  APP_HOSTING_PASSTHROUGH_ENV,
  defineAppHostingConfig,
  generateAppHostingYaml,
  isAppHostingBuild,
  loadAppHostingEnv,
  parseAppHostingYaml,
  parseFirebaseConfig,
  parseFirebaseWebappConfig,
  pruneAppHostingBuild,
  resolveFirebaseEnv,
  shouldPruneAppHostingBuild,
  withFirebaseAppHosting,
} from '../apphosting/index.js'

describe('Firebase App Hosting Config & Env Passing', () => {
  const originalEnv = { ...process.env }
  const tempDirs: string[] = []

  const makeTempDir = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'pf-apphosting-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    delete process.env.FIREBASE_WEBAPP_CONFIG
    delete process.env.NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG
    delete process.env.FIREBASE_CONFIG
    delete process.env.FIREBASE_PROJECT_ID
    delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
    delete process.env.FIREBASE_STORAGE_BUCKET
    delete process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
    delete process.env.NEXT_PUBLIC_FIREBASE_API_KEY
    delete process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
    delete process.env.NEXT_PUBLIC_FIREBASE_APP_ID
    delete process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
    delete process.env.FIREBASE_ALLOW_SSO_SIGNUP
    delete process.env.FIREBASE_APP_HOSTING
    delete process.env.X_GOOGLE_TARGET_PLATFORM
    delete process.env.BUILDER_OUTPUT
    delete process.env.GOOGLE_CLOUD_PROJECT
    delete process.env.GCLOUD_PROJECT
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('parses FIREBASE_WEBAPP_CONFIG and FIREBASE_CONFIG safely', () => {
    expect(parseFirebaseWebappConfig('')).toBeNull()
    expect(parseFirebaseWebappConfig('not-json')).toBeNull()
    expect(parseFirebaseConfig('[]')).toBeNull()

    const webapp = parseFirebaseWebappConfig(
      JSON.stringify({
        apiKey: 'AIzaTestKey',
        appId: '1:123:web:abc',
        authDomain: 'my-proj.firebaseapp.com',
        projectId: 'my-proj',
        storageBucket: 'my-proj.firebasestorage.app',
      }),
    )
    expect(webapp).toMatchObject({
      apiKey: 'AIzaTestKey',
      appId: '1:123:web:abc',
      projectId: 'my-proj',
    })

    const server = parseFirebaseConfig(
      JSON.stringify({
        locationId: 'asia-southeast1',
        projectId: 'my-proj',
        storageBucket: 'my-proj.firebasestorage.app',
      }),
    )
    expect(server).toMatchObject({
      locationId: 'asia-southeast1',
      projectId: 'my-proj',
    })
  })

  it('resolveFirebaseEnv prioritizes explicit env vars over FIREBASE_WEBAPP_CONFIG and FIREBASE_CONFIG', () => {
    const resolved = resolveFirebaseEnv({
      FIREBASE_CONFIG: JSON.stringify({ projectId: 'server-proj', storageBucket: 'server-bucket' }),
      FIREBASE_PROJECT_ID: 'explicit-proj',
      FIREBASE_WEBAPP_CONFIG: JSON.stringify({
        apiKey: 'webapp-key',
        appId: 'webapp-app',
        projectId: 'webapp-proj',
        storageBucket: 'webapp-bucket',
      }),
      NEXT_PUBLIC_FIREBASE_API_KEY: 'explicit-key',
    } as unknown as NodeJS.ProcessEnv)

    expect(resolved.projectId).toBe('explicit-proj')
    expect(resolved.storageBucket).toBe('server-bucket')
    expect(resolved.client.apiKey).toBe('explicit-key')
    expect(resolved.client.appId).toBe('webapp-app')
    expect(resolved.client.projectId).toBe('explicit-proj')
  })

  it('parses apphosting.yaml runConfig, env values, secrets, and availability lists', () => {
    const yaml = `
# App Hosting config
runConfig:
  minInstances: 0
  maxInstances: 10
  cpu: 1
  memoryMiB: 512

env:
  - variable: DATABASE_URL
    secret: DATABASE_URL
    availability:
      - BUILD
  - variable: FIREBASE_PROJECT_ID
    value: "my-demo-proj" # inline comment
    availability: [BUILD, RUNTIME]
  - variable: FIREBASE_ALLOW_SSO_SIGNUP
    value: "true"
`
    const parsed = parseAppHostingYaml(yaml)
    expect(parsed.runConfig).toEqual({
      cpu: 1,
      maxInstances: 10,
      memoryMiB: 512,
      minInstances: 0,
    })
    expect(parsed.env).toEqual([
      { availability: ['BUILD'], secret: 'DATABASE_URL', variable: 'DATABASE_URL' },
      {
        availability: ['BUILD', 'RUNTIME'],
        value: 'my-demo-proj',
        variable: 'FIREBASE_PROJECT_ID',
      },
      { value: 'true', variable: 'FIREBASE_ALLOW_SSO_SIGNUP' },
    ])
  })

  it('loads apphosting.yaml + apphosting.emulator.yaml with emulator override and phase filtering', () => {
    const dir = makeTempDir()
    writeFileSync(
      path.join(dir, 'apphosting.yaml'),
      `
env:
  - variable: DATABASE_URL
    secret: DATABASE_URL
    availability:
      - BUILD
  - variable: FIREBASE_PROJECT_ID
    value: prod-project
  - variable: FIREBASE_ALLOW_SSO_SIGNUP
    value: "false"
  - variable: RUNTIME_ONLY_VAR
    value: runtime-val
    availability:
      - RUNTIME
`,
    )
    writeFileSync(
      path.join(dir, 'apphosting.emulator.yaml'),
      `
env:
  - variable: DATABASE_URL
    value: mongodb://127.0.0.1:27017/local-db
  - variable: FIREBASE_PROJECT_ID
    value: demo-local
`,
    )

    process.env.FIREBASE_ALLOW_SSO_SIGNUP = 'true'

    const res = loadAppHostingEnv({ cwd: dir, phase: 'BUILD' })
    expect(res.loadedFiles).toHaveLength(2)
    expect(process.env.DATABASE_URL).toBe('mongodb://127.0.0.1:27017/local-db')
    expect(process.env.FIREBASE_PROJECT_ID).toBe('demo-local')
    // Existing process.env should win when override is false
    expect(process.env.FIREBASE_ALLOW_SSO_SIGNUP).toBe('true')
    // RUNTIME-only var should not be applied during BUILD phase
    expect(process.env.RUNTIME_ONLY_VAR).toBeUndefined()
  })

  it('tracks missing secret env vars when no local override exists', () => {
    const dir = makeTempDir()
    writeFileSync(
      path.join(dir, 'apphosting.yaml'),
      `
env:
  - variable: PAYLOAD_SECRET
    secret: PAYLOAD_SECRET
`,
    )
    delete process.env.PAYLOAD_SECRET
    const res = loadAppHostingEnv({ cwd: dir })
    expect(res.missingSecrets).toContain('PAYLOAD_SECRET')
  })

  it('generates and round-trips apphosting.yaml for both mongodb and postgres modes', () => {
    const mongoYaml = generateAppHostingYaml(
      defineAppHostingConfig({
        database: 'mongodb',
        features: {
          appCheck: { enabled: true, siteKey: 'site-key-123' },
          auth: { allowSSOSignup: true, providers: ['google', 'github'] },
          customClaims: { claimFields: ['role'], enabled: true },
          deviceTokens: { enabled: true },
          firestoreProjections: { collections: ['posts'], publishedOnly: true },
          jobs: { audience: 'https://example.run.app', cloudTaskQueue: 'processHeavyJob' },
          mediaCallback: { enabled: true, secretName: 'FIREBASE_MEDIA_WEBHOOK_SECRET' },
          remoteConfig: { globals: ['site-settings'], templateType: 'server' },
          storage: { bucket: 'test-proj.firebasestorage.app' },
        },
        projectId: 'test-proj',
        useWebappConfigAutoInjection: true,
      }),
    )

    const parsedMongo = parseAppHostingYaml(mongoYaml)
    expect(parsedMongo.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          availability: ['BUILD'],
          secret: 'DATABASE_URL',
          variable: 'DATABASE_URL',
        }),
        expect.objectContaining({
          availability: ['RUNTIME'],
          secret: 'DATABASE_URL_OIDC',
          variable: 'DATABASE_URL_OIDC',
        }),
        expect.objectContaining({ value: 'test-proj', variable: 'FIREBASE_PROJECT_ID' }),
        expect.objectContaining({ value: 'true', variable: 'FIREBASE_APP_CHECK_ENABLED' }),
        expect.objectContaining({
          value: 'google,github',
          variable: 'NEXT_PUBLIC_FIREBASE_SSO_PROVIDERS',
        }),
        expect.objectContaining({ value: 'posts', variable: 'FIREBASE_FIRESTORE_PROJECTIONS' }),
        expect.objectContaining({
          value: 'site-settings',
          variable: 'FIREBASE_REMOTE_CONFIG_GLOBALS',
        }),
      ]),
    )

    const pgYaml = generateAppHostingYaml({
      database: 'postgres',
      projectId: 'pg-proj',
    })
    const parsedPg = parseAppHostingYaml(pgYaml)
    expect(parsedPg.env?.some((e) => e.variable === 'DATABASE_URL_OIDC')).toBe(false)
    expect(parsedPg.env?.find((e) => e.variable === 'DATABASE_URL')).toEqual({
      availability: ['BUILD', 'RUNTIME'],
      secret: 'DATABASE_URL',
      variable: 'DATABASE_URL',
    })
  })

  it('withFirebaseAppHosting hydrates Next config env from FIREBASE_WEBAPP_CONFIG and local YAML', () => {
    const dir = makeTempDir()
    writeFileSync(
      path.join(dir, 'apphosting.yaml'),
      `
env:
  - variable: NEXT_PUBLIC_CUSTOM_FLAG
    value: enabled
`,
    )
    process.env.FIREBASE_WEBAPP_CONFIG = JSON.stringify({
      apiKey: 'AIzaFromAppHosting',
      appId: '1:999:web:xyz',
      authDomain: 'ah-proj.firebaseapp.com',
      messagingSenderId: '999',
      projectId: 'ah-proj',
      storageBucket: 'ah-proj.firebasestorage.app',
    })

    const nextCfg = withFirebaseAppHosting({ reactStrictMode: true }, { cwd: dir })
    expect(nextCfg.reactStrictMode).toBe(true)
    expect(nextCfg.env).toMatchObject({
      NEXT_PUBLIC_CUSTOM_FLAG: 'enabled',
      NEXT_PUBLIC_FIREBASE_API_KEY: 'AIzaFromAppHosting',
      NEXT_PUBLIC_FIREBASE_APP_ID: '1:999:web:xyz',
      NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'ah-proj.firebaseapp.com',
      NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '999',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'ah-proj',
      NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'ah-proj.firebasestorage.app',
      NEXT_PUBLIC_FIREBASE_WEBAPP_CONFIG: process.env.FIREBASE_WEBAPP_CONFIG,
    })
  })

  it('isAppHostingBuild only returns true when FIREBASE_APP_HOSTING === "1"', () => {
    expect(isAppHostingBuild({})).toBe(false)
    expect(isAppHostingBuild({ FIREBASE_APP_HOSTING: '0' })).toBe(false)
    expect(isAppHostingBuild({ FIREBASE_APP_HOSTING: 'true' })).toBe(false)
    expect(isAppHostingBuild({ FIREBASE_APP_HOSTING: '1' })).toBe(true)
  })

  it('withFirebaseAppHosting optimizes Next.js build strictly on FIREBASE_APP_HOSTING=1 and respects overrides', () => {
    const dir = makeTempDir()

    // Local / CI: leaves typescript & experimental untouched
    const localCfg = withFirebaseAppHosting(
      {
        experimental: { turbopackServerFastRefresh: false },
      },
      { cwd: dir },
    )
    expect(localCfg.typescript).toBeUndefined()
    expect(localCfg.experimental).toEqual({ turbopackServerFastRefresh: false })

    // App Hosting Cloud Build: skips duplicate tsc and throwaway Turbopack FS build cache
    process.env.FIREBASE_APP_HOSTING = '1'
    const ahCfg = withFirebaseAppHosting(
      {
        experimental: { turbopackServerFastRefresh: false },
        typescript: { tsconfigPath: './tsconfig.json' },
      },
      { cwd: dir },
    )
    expect(ahCfg.typescript).toEqual({
      ignoreBuildErrors: true,
      tsconfigPath: './tsconfig.json',
    })
    expect(ahCfg.experimental).toEqual({
      turbopackFileSystemCacheForBuild: false,
      turbopackServerFastRefresh: false,
    })

    // Explicit user NextConfig settings win
    const explicitUserCfg = withFirebaseAppHosting(
      {
        experimental: { turbopackFileSystemCacheForBuild: true },
        typescript: { ignoreBuildErrors: false },
      },
      { cwd: dir },
    )
    expect(explicitUserCfg.typescript).toEqual({ ignoreBuildErrors: false })
    expect(explicitUserCfg.experimental).toEqual({ turbopackFileSystemCacheForBuild: true })

    // optimizeBuild: false disables all build optimizations
    const optOutCfg = withFirebaseAppHosting({}, { cwd: dir, optimizeBuild: false })
    expect(optOutCfg.typescript).toBeUndefined()
    expect(optOutCfg.experimental).toBeUndefined()

    // Partial object override
    const partialOptCfg = withFirebaseAppHosting(
      {},
      { cwd: dir, optimizeBuild: { disableTurbopackFsCache: false, skipTypeCheck: true } },
    )
    expect(partialOptCfg.typescript).toEqual({ ignoreBuildErrors: true })
    expect(partialOptCfg.experimental).toBeUndefined()
  })

  it('defineAppHostingConfig and generateAppHostingYaml emit BUILD-only build optimization vars when requested', () => {
    const yaml = generateAppHostingYaml({
      buildOptimizations: {
        disableNextTelemetry: true,
        turborepo: true,
      },
      projectId: 'opt-proj',
      runConfig: { minInstances: 1 },
    })

    const parsed = parseAppHostingYaml(yaml)
    expect(parsed.runConfig).toEqual({ minInstances: 1 })
    expect(parsed.env).toEqual(
      expect.arrayContaining([
        { availability: ['BUILD'], value: 'local:', variable: 'TURBO_CACHE' },
        { availability: ['BUILD'], value: '1', variable: 'TURBO_TELEMETRY_DISABLED' },
        { availability: ['BUILD'], value: '1', variable: 'NEXT_TELEMETRY_DISABLED' },
      ]),
    )

    // Emulator mode omits Cloud Build optimization vars
    const emulatorCfg = defineAppHostingConfig({
      buildOptimizations: { disableNextTelemetry: true, turborepo: true },
      emulator: true,
      projectId: 'opt-proj',
    })
    expect(emulatorCfg.env?.some((e) => e.variable === 'TURBO_CACHE')).toBe(false)
    expect(emulatorCfg.env?.some((e) => e.variable === 'NEXT_TELEMETRY_DISABLED')).toBe(false)
  })

  it('shouldPruneAppHostingBuild requires all three App Hosting CNB markers', () => {
    expect(APP_HOSTING_PASSTHROUGH_ENV).toEqual([
      'FIREBASE_APP_HOSTING',
      'X_GOOGLE_TARGET_PLATFORM',
      'BUILDER_OUTPUT',
    ])
    expect(shouldPruneAppHostingBuild({})).toBe(false)
    expect(shouldPruneAppHostingBuild({ FIREBASE_APP_HOSTING: '1' })).toBe(false)
    expect(
      shouldPruneAppHostingBuild({
        FIREBASE_APP_HOSTING: '1',
        X_GOOGLE_TARGET_PLATFORM: 'fah',
      }),
    ).toBe(false)
    expect(
      shouldPruneAppHostingBuild({
        BUILDER_OUTPUT: '/tmp/out',
        FIREBASE_APP_HOSTING: '1',
        X_GOOGLE_TARGET_PLATFORM: 'other',
      }),
    ).toBe(false)
    expect(
      shouldPruneAppHostingBuild({
        BUILDER_OUTPUT: '/tmp/out',
        FIREBASE_APP_HOSTING: '1',
        X_GOOGLE_TARGET_PLATFORM: 'fah',
      }),
    ).toBe(true)
  })

  it('pruneAppHostingBuild skips without all CNB markers and fails fast when standalone/static outputs are missing', () => {
    const dir = makeTempDir()
    mkdirSync(path.join(dir, '.next/cache'), { recursive: true })
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true })

    // Incomplete markers -> no-op
    const skippedRes = pruneAppHostingBuild({
      env: { FIREBASE_APP_HOSTING: '1' },
      workspaceRoot: dir,
    })
    expect(skippedRes).toEqual({ pruned: [], skipped: true })
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true)
    expect(existsSync(path.join(dir, '.next/cache'))).toBe(true)

    const fullMarkers = {
      BUILDER_OUTPUT: '/tmp/builder-out',
      FIREBASE_APP_HOSTING: '1',
      X_GOOGLE_TARGET_PLATFORM: 'fah',
    }

    // Missing standalone server.js -> throws without deleting node_modules or cache
    expect(() => pruneAppHostingBuild({ env: fullMarkers, workspaceRoot: dir })).toThrow(
      /missing standalone server output/i,
    )
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true)
    expect(existsSync(path.join(dir, '.next/cache'))).toBe(true)

    // Missing .next/static -> throws without deleting node_modules or cache
    mkdirSync(path.join(dir, '.next/standalone'), { recursive: true })
    writeFileSync(path.join(dir, '.next/standalone/server.js'), '// server')
    expect(() => pruneAppHostingBuild({ env: fullMarkers, workspaceRoot: dir })).toThrow(
      /missing static output/i,
    )
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true)
    expect(existsSync(path.join(dir, '.next/cache'))).toBe(true)
  })

  it('pruneAppHostingBuild rejects path traversal and protected output overlaps before deleting anything', () => {
    const dir = makeTempDir()
    mkdirSync(path.join(dir, '.next/standalone'), { recursive: true })
    mkdirSync(path.join(dir, '.next/static'), { recursive: true })
    mkdirSync(path.join(dir, '.next/cache'), { recursive: true })
    writeFileSync(path.join(dir, '.next/standalone/server.js'), '// server')

    const fullMarkers = {
      BUILDER_OUTPUT: '/tmp/builder-out',
      FIREBASE_APP_HOSTING: '1',
      X_GOOGLE_TARGET_PLATFORM: 'fah',
    }

    expect(() =>
      pruneAppHostingBuild({
        env: fullMarkers,
        extraPaths: ['../outside'],
        workspaceRoot: dir,
      }),
    ).toThrow(/outside workspaceRoot/i)

    expect(() =>
      pruneAppHostingBuild({
        env: fullMarkers,
        extraPaths: ['.next/standalone'],
        workspaceRoot: dir,
      }),
    ).toThrow(/protected Next\.js output/i)

    expect(() =>
      pruneAppHostingBuild({
        env: fullMarkers,
        extraPaths: ['.next'],
        workspaceRoot: dir,
      }),
    ).toThrow(/protected Next\.js output/i)

    expect(existsSync(path.join(dir, '.next/cache'))).toBe(true)
  })

  it('pruneAppHostingBuild prunes single-app and monorepo build artifacts while preserving standalone + static', () => {
    const fullMarkers = {
      BUILDER_OUTPUT: '/tmp/builder-out',
      FIREBASE_APP_HOSTING: '1',
      X_GOOGLE_TARGET_PLATFORM: 'fah',
    }

    // Single-app layout
    const singleDir = makeTempDir()
    for (const rel of [
      '.next/cache/turbopack',
      '.next/server/app',
      '.next/diagnostics',
      '.next/types',
      '.next/standalone/node_modules',
      '.next/static/chunks',
      '.pnpm-store/v10',
      'node_modules/payload',
      'public',
    ]) {
      mkdirSync(path.join(singleDir, rel), { recursive: true })
    }
    writeFileSync(path.join(singleDir, '.next/standalone/server.js'), '// server')
    writeFileSync(path.join(singleDir, '.next/routes-manifest.json'), '{}')
    writeFileSync(path.join(singleDir, 'apphosting.yaml'), 'runConfig:\n  minInstances: 0\n')

    // dryRun leaves everything intact
    const dryRes = pruneAppHostingBuild({
      dryRun: true,
      env: fullMarkers,
      workspaceRoot: singleDir,
    })
    expect(dryRes.skipped).toBe(false)
    expect(dryRes.pruned).toEqual([
      '.next/cache',
      '.next/server',
      '.next/diagnostics',
      '.next/types',
      '.pnpm-store',
      'node_modules',
    ])
    expect(existsSync(path.join(singleDir, 'node_modules'))).toBe(true)

    // Actual prune
    const singleRes = pruneAppHostingBuild({ env: fullMarkers, workspaceRoot: singleDir })
    expect(singleRes.skipped).toBe(false)
    expect(singleRes.standaloneServerPath).toBe('.next/standalone/server.js')
    expect(singleRes.pruned).toEqual([
      '.next/cache',
      '.next/server',
      '.next/diagnostics',
      '.next/types',
      '.pnpm-store',
      'node_modules',
    ])
    expect(existsSync(path.join(singleDir, '.next/cache'))).toBe(false)
    expect(existsSync(path.join(singleDir, '.next/server'))).toBe(false)
    expect(existsSync(path.join(singleDir, '.pnpm-store'))).toBe(false)
    expect(existsSync(path.join(singleDir, 'node_modules'))).toBe(false)
    expect(existsSync(path.join(singleDir, '.next/standalone/server.js'))).toBe(true)
    expect(existsSync(path.join(singleDir, '.next/standalone/node_modules'))).toBe(true)
    expect(existsSync(path.join(singleDir, '.next/static/chunks'))).toBe(true)
    expect(existsSync(path.join(singleDir, '.next/routes-manifest.json'))).toBe(true)
    expect(existsSync(path.join(singleDir, 'public'))).toBe(true)
    expect(existsSync(path.join(singleDir, 'apphosting.yaml'))).toBe(true)

    // Monorepo layout with appDir and extraPaths + keep flags
    const monoDir = makeTempDir()
    for (const rel of [
      'apps/web/.next/cache',
      'apps/web/.next/server',
      'apps/web/.next/diagnostics',
      'apps/web/.next/types',
      'apps/web/.next/standalone/apps/web',
      'apps/web/.next/static',
      'apps/web/node_modules',
      'packages/core/node_modules',
      '.pnpm-store',
      'node_modules',
    ]) {
      mkdirSync(path.join(monoDir, rel), { recursive: true })
    }
    writeFileSync(path.join(monoDir, 'apps/web/.next/standalone/apps/web/server.js'), '// mono')

    const monoKeepRes = pruneAppHostingBuild({
      appDir: 'apps/web',
      env: fullMarkers,
      extraPaths: ['packages/core/node_modules'],
      pruneNodeModules: false,
      prunePnpmStore: false,
      workspaceRoot: monoDir,
    })
    expect(monoKeepRes.pruned).toEqual([
      'apps/web/.next/cache',
      'apps/web/.next/server',
      'apps/web/.next/diagnostics',
      'apps/web/.next/types',
      'packages/core/node_modules',
    ])
    expect(existsSync(path.join(monoDir, '.pnpm-store'))).toBe(true)
    expect(existsSync(path.join(monoDir, 'node_modules'))).toBe(true)
    expect(existsSync(path.join(monoDir, 'apps/web/node_modules'))).toBe(true)

    const monoFullRes = pruneAppHostingBuild({
      appDir: 'apps/web',
      env: fullMarkers,
      workspaceRoot: monoDir,
    })
    expect(monoFullRes.standaloneServerPath).toBe('apps/web/.next/standalone/apps/web/server.js')
    expect(monoFullRes.pruned).toEqual(['.pnpm-store', 'apps/web/node_modules', 'node_modules'])
    expect(existsSync(path.join(monoDir, 'apps/web/.next/standalone/apps/web/server.js'))).toBe(
      true,
    )
    expect(existsSync(path.join(monoDir, 'apps/web/.next/static'))).toBe(true)
  })
})
