#!/usr/bin/env node
/* eslint-disable no-console */
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  type AppHostingDatabaseMode,
  type AppHostingFeaturesConfig,
  generateAppHostingYaml,
} from '../apphosting/config.js'
import { pruneAppHostingBuild } from '../apphosting/prune.js'

export interface TemplateMetadata {
  description: string
  name: 'full' | 'minimal'
}

export const TEMPLATE_DEFINITIONS: TemplateMetadata[] = [
  {
    name: 'full',
    description:
      'Full Firebase stack: Auth + SSO + Custom Claims, Private Storage, App Check, Cloud Scheduler/Tasks, Gen 2 Media Functions, Remote Config, FCM, Firestore CQRS + Vector RAG, and GCP Logging.',
  },
  {
    name: 'minimal',
    description:
      'Minimal Firebase starter: Auth + SSO, Private Cloud Storage, and App Hosting env passing.',
  },
]

const TEXT_EXTENSIONS = new Set([
  '.css',
  '.example',
  '.firebaserc',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.rules',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
])

function getPackageRoot(): string {
  const filename = fileURLToPath(import.meta.url)
  const dirname = path.dirname(filename)
  return path.resolve(dirname, '../..')
}

function isTextFile(filePath: string): boolean {
  const base = path.basename(filePath)
  if (base === '.firebaserc' || base === '.env.example') {
    return true
  }
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

function sanitizePackageName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'payload-firebase-app'
}

function getDbReplacements(db: AppHostingDatabaseMode): Record<string, string> {
  if (db === 'postgres') {
    return {
      __DB_CALL__: 'withFirebasePostgresDb()',
      __DB_IMPORT__: 'withFirebasePostgresDb',
      __DB_PACKAGE__: '@payloadcms/db-postgres',
      __DB_SUBPATH__: 'db/postgres',
    }
  }
  return {
    __DB_CALL__: 'withFirebaseDb()',
    __DB_IMPORT__: 'withFirebaseDb',
    __DB_PACKAGE__: '@payloadcms/db-mongodb',
    __DB_SUBPATH__: 'db',
  }
}

function replacePlaceholdersInDir(dir: string, replacements: Record<string, string>): void {
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') {
        continue
      }
      replacePlaceholdersInDir(fullPath, replacements)
      continue
    }
    if (!isTextFile(fullPath)) {
      continue
    }
    let content = readFileSync(fullPath, 'utf8')
    let changed = false
    for (const [token, value] of Object.entries(replacements)) {
      if (content.includes(token)) {
        content = content.split(token).join(value)
        changed = true
      }
    }
    if (changed) {
      writeFileSync(fullPath, content, 'utf8')
    }
  }
}

function parseFeaturesFlag(
  featuresRaw: string | undefined,
  templateName: 'full' | 'minimal',
  projectId: string,
  region: string,
): AppHostingFeaturesConfig {
  const defaultFeatures: AppHostingFeaturesConfig =
    templateName === 'full'
      ? {
          appCheck: { enabled: false },
          auth: { allowSSOSignup: true, providers: ['google'], requireEmailVerified: true },
          customClaims: { claimFields: ['role'], enabled: true, revokeTokensOnChange: true },
          deviceTokens: { enabled: true },
          firestoreProjections: { collections: ['posts'], publishedOnly: true, vectorSync: true },
          jobs: {
            cloudTaskQueue: `locations/${region}/functions/processHeavyJob`,
            cronSecretName: 'CRON_SECRET',
          },
          mediaCallback: {
            allowedCollections: ['media'],
            enabled: true,
            secretName: 'FIREBASE_MEDIA_WEBHOOK_SECRET',
          },
          remoteConfig: { globals: ['site-settings'], templateType: 'server' },
          storage: { bucket: `${projectId}.firebasestorage.app` },
        }
      : {
          auth: { allowSSOSignup: true, providers: ['google'], requireEmailVerified: true },
          storage: { bucket: `${projectId}.firebasestorage.app` },
        }

  if (!featuresRaw || featuresRaw === 'all' || featuresRaw === 'default') {
    return defaultFeatures
  }

  const selected = new Set(
    featuresRaw
      .split(',')
      .map((f) => f.trim().toLowerCase())
      .filter(Boolean),
  )

  return {
    ...(selected.has('app-check') || selected.has('appcheck')
      ? { appCheck: { enabled: true } }
      : {}),
    ...(selected.has('auth') || selected.has('sso')
      ? { auth: { allowSSOSignup: true, providers: ['google'], requireEmailVerified: true } }
      : {}),
    ...(selected.has('claims') || selected.has('custom-claims')
      ? { customClaims: { claimFields: ['role'], enabled: true, revokeTokensOnChange: true } }
      : {}),
    ...(selected.has('messaging') || selected.has('fcm') || selected.has('device-tokens')
      ? { deviceTokens: { enabled: true } }
      : {}),
    ...(selected.has('firestore') || selected.has('vector')
      ? {
          firestoreProjections: {
            collections: ['posts'],
            publishedOnly: true,
            vectorSync: selected.has('vector'),
          },
        }
      : {}),
    ...(selected.has('jobs') || selected.has('tasks')
      ? {
          jobs: {
            cloudTaskQueue: `locations/${region}/functions/processHeavyJob`,
            cronSecretName: 'CRON_SECRET',
          },
        }
      : {}),
    ...(selected.has('functions') || selected.has('media-callback')
      ? {
          mediaCallback: {
            allowedCollections: ['media'],
            enabled: true,
            secretName: 'FIREBASE_MEDIA_WEBHOOK_SECRET',
          },
        }
      : {}),
    ...(selected.has('remote-config') || selected.has('remoteconfig')
      ? { remoteConfig: { globals: ['site-settings'], templateType: 'server' } }
      : {}),
    ...(selected.has('storage') ? { storage: { bucket: `${projectId}.firebasestorage.app` } } : {}),
  }
}

async function downloadGitHubTemplate(
  repo: string,
  branch: string,
  templateName: string,
  destDir: string,
): Promise<void> {
  const url = `https://github.com/${repo}/archive/refs/heads/${branch}.tar.gz`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(
      `Failed to fetch template tarball from ${url} (HTTP ${res.status}). If the repository is private or unpublished, omit "--source github" to use the bundled local templates.`,
    )
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'pf-gh-template-'))
  try {
    const tgzPath = path.join(tmpDir, 'repo.tar.gz')
    const buffer = Buffer.from(await res.arrayBuffer())
    writeFileSync(tgzPath, buffer)

    execFileSync('tar', ['-xzf', tgzPath, '-C', tmpDir], { stdio: 'pipe' })
    const extractedRoot = readdirSync(tmpDir).find((entry) => {
      const full = path.join(tmpDir, entry)
      return entry !== 'repo.tar.gz' && statSync(full).isDirectory()
    })
    if (!extractedRoot) {
      throw new Error('Could not locate extracted repository directory in GitHub tarball.')
    }

    const templateSrc = path.join(tmpDir, extractedRoot, 'templates', templateName)
    if (!existsSync(templateSrc)) {
      throw new Error(`Template "${templateName}" was not found inside ${repo}@${branch}.`)
    }
    cpSync(templateSrc, destDir, { recursive: true })
  } finally {
    rmSync(tmpDir, { force: true, recursive: true })
  }
}

function printHelp(): void {
  console.log(`
@pamberton/plugin-firebase CLI

Usage:
  plugin-firebase <command> [options]

Commands:
  templates                   List available Payload + Firebase starter templates
  create [dir]                Scaffold a new Payload CMS + Firebase project
  init                        Add Firebase App Hosting config & rules to an existing Payload project
  generate:apphosting         Generate apphosting.yaml or apphosting.emulator.yaml
  prune:apphosting            Prune build-only caches/node_modules inside Firebase App Hosting

Options for "create":
  --template <full|minimal>   Template preset (default: full)
  --db <mongodb|postgres>     Primary database adapter (default: mongodb)
  --project <id>              Firebase / GCP Project ID (default: your-firebase-project-id)
  --region <region>           Primary GCP region (default: asia-southeast1)
  --source <local|github>     Template source (default: local)
  --repo <owner/repo>         GitHub repository for --source github (default: pamberton/plugin-firebase)
  --branch <branch>           GitHub branch for --source github (default: main)
  --force                     Allow scaffolding into a non-empty directory

Options for "init" and "generate:apphosting":
  --dir <path>                Target project directory (default: .)
  --out <file>                Output YAML file path (generate:apphosting)
  --emulator                  Generate apphosting.emulator.yaml instead of apphosting.yaml
  --stdout                    Print generated YAML to stdout instead of writing a file
  --db <mongodb|postgres>     Primary database adapter (default: mongodb)
  --project <id>              Firebase / GCP Project ID (default: your-firebase-project-id)
  --region <region>           Primary GCP region (default: asia-southeast1)
  --features <list>           Comma-separated features or "all"
  --turborepo                 Emit TURBO_CACHE/TURBO_TELEMETRY_DISABLED BUILD vars (generate:apphosting)
  --force                     Overwrite existing files

Options for "prune:apphosting":
  --dir <path>                Workspace root directory (default: .)
  --app-dir <path>            Next.js app directory relative to --dir (default: .)
  --next-dir <path>           Next.js output directory relative to --app-dir (default: .next)
  --extra <paths>             Comma-separated extra workspace-relative paths to prune
  --keep-node-modules         Preserve node_modules directories
  --keep-pnpm-store           Preserve .pnpm-store directory
  --dry-run                   Preview paths that would be pruned without deleting
`)
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...rest] = argv

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp()
    return 0
  }

  if (command === 'templates') {
    console.log('Available @pamberton/plugin-firebase templates:\n')
    for (const tpl of TEMPLATE_DEFINITIONS) {
      console.log(`  - ${tpl.name}: ${tpl.description}`)
    }
    return 0
  }

  if (command === 'create') {
    const parsed = parseArgs({
      allowPositionals: true,
      args: rest,
      options: {
        branch: { type: 'string', default: 'main' },
        db: { type: 'string', default: 'mongodb' },
        dir: { type: 'string' },
        features: { type: 'string', default: 'all' },
        force: { type: 'boolean', default: false },
        project: { type: 'string', default: 'your-firebase-project-id' },
        region: { type: 'string', default: 'asia-southeast1' },
        repo: { type: 'string', default: 'pamberton/plugin-firebase' },
        source: { type: 'string', default: 'local' },
        template: { type: 'string', default: 'full' },
      },
    })

    const targetDir = path.resolve(
      process.cwd(),
      parsed.values.dir || parsed.positionals[0] || 'payload-firebase-app',
    )
    const templateName = parsed.values.template === 'minimal' ? 'minimal' : 'full'
    const dbMode: AppHostingDatabaseMode = parsed.values.db === 'postgres' ? 'postgres' : 'mongodb'
    const projectId = parsed.values.project
    const region = parsed.values.region
    const appName = sanitizePackageName(path.basename(targetDir))

    if (existsSync(targetDir) && readdirSync(targetDir).length > 0 && !parsed.values.force) {
      throw new Error(
        `Target directory "${targetDir}" already exists and is not empty. Pass --force to overwrite.`,
      )
    }

    mkdirSync(targetDir, { recursive: true })

    if (parsed.values.source === 'github') {
      await downloadGitHubTemplate(
        parsed.values.repo,
        parsed.values.branch,
        templateName,
        targetDir,
      )
    } else {
      const localTemplateDir = path.join(getPackageRoot(), 'templates', templateName)
      if (!existsSync(localTemplateDir)) {
        throw new Error(`Bundled template directory not found at ${localTemplateDir}`)
      }
      cpSync(localTemplateDir, targetDir, { recursive: true })
    }

    if (dbMode === 'postgres') {
      const composePath = path.join(targetDir, 'compose.mongodb.yml')
      if (existsSync(composePath)) {
        rmSync(composePath)
      }
    }

    replacePlaceholdersInDir(targetDir, {
      __APP_NAME__: appName,
      __PROJECT_ID__: projectId,
      __REGION__: region,
      ...getDbReplacements(dbMode),
    })

    const features = parseFeaturesFlag(parsed.values.features, templateName, projectId, region)
    writeFileSync(
      path.join(targetDir, 'apphosting.yaml'),
      generateAppHostingYaml({
        database: dbMode,
        features,
        projectId,
        region,
        useWebappConfigAutoInjection: true,
      }),
      'utf8',
    )
    writeFileSync(
      path.join(targetDir, 'apphosting.emulator.yaml'),
      generateAppHostingYaml({
        database: dbMode,
        emulator: true,
        features,
        projectId,
        region,
      }),
      'utf8',
    )

    console.log(`\nCreated Payload + Firebase (${templateName}, ${dbMode}) project in ${targetDir}`)
    console.log('\nNext steps:')
    console.log(`  cd ${path.relative(process.cwd(), targetDir) || '.'}`)
    console.log('  pnpm install')
    if (dbMode === 'mongodb') {
      console.log('  docker compose -f compose.mongodb.yml up -d')
    }
    console.log('  firebase emulators:start --only auth,firestore,storage')
    console.log('  pnpm dev\n')
    return 0
  }

  if (command === 'init') {
    const parsed = parseArgs({
      allowPositionals: true,
      args: rest,
      options: {
        db: { type: 'string', default: 'mongodb' },
        dir: { type: 'string', default: '.' },
        features: { type: 'string', default: 'all' },
        force: { type: 'boolean', default: false },
        project: { type: 'string', default: 'your-firebase-project-id' },
        region: { type: 'string', default: 'asia-southeast1' },
      },
    })

    const targetDir = path.resolve(process.cwd(), parsed.values.dir)
    const dbMode: AppHostingDatabaseMode = parsed.values.db === 'postgres' ? 'postgres' : 'mongodb'
    const projectId = parsed.values.project
    const region = parsed.values.region
    const features = parseFeaturesFlag(parsed.values.features, 'full', projectId, region)

    mkdirSync(targetDir, { recursive: true })

    const filesToWrite: Array<[string, string]> = [
      [
        'apphosting.yaml',
        generateAppHostingYaml({
          database: dbMode,
          features,
          projectId,
          region,
          useWebappConfigAutoInjection: true,
        }),
      ],
      [
        'apphosting.emulator.yaml',
        generateAppHostingYaml({
          database: dbMode,
          emulator: true,
          features,
          projectId,
          region,
        }),
      ],
      [
        'firestore.rules',
        `rules_version = '2';\n\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /posts/{postId} {\n      allow read: if true;\n      allow write: if false;\n    }\n    match /{document=**} {\n      allow read, write: if false;\n    }\n  }\n}\n`,
      ],
      [
        'storage.rules',
        `rules_version = '2';\n\nservice firebase.storage {\n  match /b/{bucket}/o {\n    match /{allPaths=**} {\n      allow read, write: if false;\n    }\n  }\n}\n`,
      ],
    ]

    for (const [relPath, content] of filesToWrite) {
      const fullPath = path.join(targetDir, relPath)
      if (!existsSync(fullPath) || parsed.values.force) {
        writeFileSync(fullPath, content, 'utf8')
        console.log(`Wrote ${relPath}`)
      } else {
        console.log(`Skipped existing ${relPath} (pass --force to overwrite)`)
      }
    }

    const dbSubpath =
      dbMode === 'postgres'
        ? '@pamberton/plugin-firebase/db/postgres'
        : '@pamberton/plugin-firebase/db'
    const dbHelper = dbMode === 'postgres' ? 'withFirebasePostgresDb' : 'withFirebaseDb'

    console.log('\nAdd these wrappers to your existing Payload project:')
    console.log(
      `  1. next.config.mjs: wrap withFirebaseAppHosting(withPayload(nextConfig)) from "@pamberton/plugin-firebase/apphosting"`,
    )
    console.log(
      `  2. payload.config.ts: wrap db with ${dbHelper}() from "${dbSubpath}" and add firebasePlugin()`,
    )
    console.log(
      `  3. package.json: update "build" script to "next build && plugin-firebase prune:apphosting"`,
    )
    return 0
  }

  if (command === 'generate:apphosting') {
    const parsed = parseArgs({
      allowPositionals: true,
      args: rest,
      options: {
        db: { type: 'string', default: 'mongodb' },
        emulator: { type: 'boolean', default: false },
        features: { type: 'string', default: 'all' },
        out: { type: 'string' },
        project: { type: 'string', default: 'your-firebase-project-id' },
        region: { type: 'string', default: 'asia-southeast1' },
        stdout: { type: 'boolean', default: false },
        turborepo: { type: 'boolean', default: false },
      },
    })

    const dbMode: AppHostingDatabaseMode = parsed.values.db === 'postgres' ? 'postgres' : 'mongodb'
    const projectId = parsed.values.project
    const region = parsed.values.region
    const features = parseFeaturesFlag(parsed.values.features, 'full', projectId, region)

    const yaml = generateAppHostingYaml({
      ...(parsed.values.turborepo ? { buildOptimizations: { turborepo: true } } : {}),
      database: dbMode,
      emulator: parsed.values.emulator,
      features,
      projectId,
      region,
      useWebappConfigAutoInjection: !parsed.values.emulator,
    })

    if (parsed.values.stdout) {
      process.stdout.write(yaml)
      return 0
    }

    const defaultFilename = parsed.values.emulator ? 'apphosting.emulator.yaml' : 'apphosting.yaml'
    const outPath = path.resolve(process.cwd(), parsed.values.out || defaultFilename)
    writeFileSync(outPath, yaml, 'utf8')
    console.log(`Generated ${outPath}`)
    return 0
  }

  if (command === 'prune:apphosting') {
    const parsed = parseArgs({
      allowPositionals: true,
      args: rest,
      options: {
        'app-dir': { type: 'string', default: '.' },
        dir: { type: 'string', default: '.' },
        'dry-run': { type: 'boolean', default: false },
        extra: { type: 'string' },
        'keep-node-modules': { type: 'boolean', default: false },
        'keep-pnpm-store': { type: 'boolean', default: false },
        'next-dir': { type: 'string', default: '.next' },
      },
    })

    const extraPaths = parsed.values.extra
      ? parsed.values.extra
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined

    const result = pruneAppHostingBuild({
      appDir: parsed.values['app-dir'],
      dryRun: parsed.values['dry-run'],
      extraPaths,
      nextDir: parsed.values['next-dir'],
      pruneNodeModules: !parsed.values['keep-node-modules'],
      prunePnpmStore: !parsed.values['keep-pnpm-store'],
      workspaceRoot: path.resolve(process.cwd(), parsed.values.dir),
    })

    if (!result.skipped) {
      const prefix = parsed.values['dry-run'] ? '(dry-run) Would prune' : 'Pruned'
      console.log(
        `[plugin-firebase] ${prefix} ${result.pruned.length} App Hosting build path(s): ${result.pruned.join(', ') || '(none found)'}`,
      )
    }
    return 0
  }

  throw new Error(`Unknown command "${command}". Run "plugin-firebase --help" for usage.`)
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) {
    return false
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

if (isExecutedDirectly()) {
  runCli()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
