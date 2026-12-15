import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { parseAppHostingYaml } from '../apphosting/env.js'
import { runCli, TEMPLATE_DEFINITIONS } from '../cli/index.js'

describe('Template & App Hosting CLI', () => {
  const originalEnv = { ...process.env }
  const tempDirs: string[] = []

  const makeTempDir = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'pf-cli-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    process.env = { ...originalEnv }
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('lists full and minimal templates', async () => {
    expect(TEMPLATE_DEFINITIONS.map((t) => t.name)).toEqual(['full', 'minimal'])
    expect(await runCli(['templates'])).toBe(0)
  })

  it('scaffolds full mongodb template with replaced placeholders and App Hosting YAMLs', async () => {
    const root = makeTempDir()
    const target = path.join(root, 'my-cms-app')

    const code = await runCli([
      'create',
      target,
      '--template',
      'full',
      '--db',
      'mongodb',
      '--project',
      'demo-test-123',
      '--region',
      'us-central1',
    ])
    expect(code).toBe(0)

    const pkg = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      name: string
      scripts: Record<string, string>
    }
    expect(pkg.name).toBe('my-cms-app')
    expect(pkg.dependencies['@payloadcms/db-mongodb']).toBeDefined()
    expect(pkg.scripts.build).toBe('next build && plugin-firebase prune:apphosting')
    expect(pkg.scripts.typecheck).toBe('tsc --noEmit')

    const firebaseJson = JSON.parse(readFileSync(path.join(target, 'firebase.json'), 'utf8')) as {
      apphosting: Array<{ ignore: string[] }>
    }
    expect(firebaseJson.apphosting[0]?.ignore).toEqual(
      expect.arrayContaining(['.next', '.pnpm-store']),
    )

    const firebaserc = readFileSync(path.join(target, '.firebaserc'), 'utf8')
    expect(firebaserc).toContain('demo-test-123')

    const payloadCfg = readFileSync(path.join(target, 'src/payload.config.ts'), 'utf8')
    expect(payloadCfg).toContain('withFirebaseDb()')

    const fnSrc = readFileSync(path.join(target, 'functions/src/index.ts'), 'utf8')
    expect(fnSrc).toContain('us-central1')

    const parsedYaml = parseAppHostingYaml(
      readFileSync(path.join(target, 'apphosting.yaml'), 'utf8'),
    )
    expect(parsedYaml.env?.some((e) => e.variable === 'DATABASE_URL_OIDC')).toBe(true)
    expect(existsSync(path.join(target, 'apphosting.emulator.yaml'))).toBe(true)
    expect(existsSync(path.join(target, 'compose.mongodb.yml'))).toBe(true)
  })

  it('scaffolds minimal postgres template without compose.mongodb.yml', async () => {
    const root = makeTempDir()
    const target = path.join(root, 'pg-app')

    const code = await runCli([
      'create',
      target,
      '--template',
      'minimal',
      '--db',
      'postgres',
      '--project',
      'pg-proj-456',
    ])
    expect(code).toBe(0)

    const pkg = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      scripts: Record<string, string>
    }
    expect(pkg.dependencies['@payloadcms/db-postgres']).toBeDefined()
    expect(pkg.scripts.build).toBe('next build && plugin-firebase prune:apphosting')
    expect(pkg.scripts.typecheck).toBe('tsc --noEmit')
    expect(existsSync(path.join(target, 'compose.mongodb.yml'))).toBe(false)

    const firebaseJson = JSON.parse(readFileSync(path.join(target, 'firebase.json'), 'utf8')) as {
      apphosting: Array<{ ignore: string[] }>
    }
    expect(firebaseJson.apphosting[0]?.ignore).toEqual(
      expect.arrayContaining(['.next', '.pnpm-store']),
    )

    const payloadCfg = readFileSync(path.join(target, 'src/payload.config.ts'), 'utf8')
    expect(payloadCfg).toContain('withFirebasePostgresDb()')

    const parsedYaml = parseAppHostingYaml(
      readFileSync(path.join(target, 'apphosting.yaml'), 'utf8'),
    )
    expect(parsedYaml.env?.some((e) => e.variable === 'DATABASE_URL_OIDC')).toBe(false)
  })

  it('initializes brownfield project and respects existing files unless --force is passed', async () => {
    const dir = makeTempDir()
    writeFileSync(path.join(dir, 'firestore.rules'), '// custom rules\n')

    expect(
      await runCli(['init', '--dir', dir, '--project', 'brownfield-proj', '--db', 'postgres']),
    ).toBe(0)

    expect(readFileSync(path.join(dir, 'firestore.rules'), 'utf8')).toBe('// custom rules\n')
    expect(existsSync(path.join(dir, 'apphosting.yaml'))).toBe(true)
    expect(existsSync(path.join(dir, 'apphosting.emulator.yaml'))).toBe(true)
    expect(existsSync(path.join(dir, 'storage.rules'))).toBe(true)
  })

  it('generates apphosting.yaml via generate:apphosting', async () => {
    const dir = makeTempDir()
    const outFile = path.join(dir, 'custom-apphosting.yaml')

    expect(
      await runCli([
        'generate:apphosting',
        '--out',
        outFile,
        '--project',
        'gen-proj',
        '--features',
        'auth,storage,app-check',
      ]),
    ).toBe(0)

    const parsed = parseAppHostingYaml(readFileSync(outFile, 'utf8'))
    expect(parsed.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'gen-proj', variable: 'FIREBASE_PROJECT_ID' }),
        expect.objectContaining({ value: 'true', variable: 'FIREBASE_APP_CHECK_ENABLED' }),
        expect.objectContaining({
          value: 'gen-proj.firebasestorage.app',
          variable: 'FIREBASE_STORAGE_BUCKET',
        }),
      ]),
    )
  })

  it('generates TURBO_CACHE and TURBO_TELEMETRY_DISABLED with generate:apphosting --turborepo', async () => {
    const dir = makeTempDir()
    const outFile = path.join(dir, 'turbo-apphosting.yaml')

    expect(
      await runCli([
        'generate:apphosting',
        '--out',
        outFile,
        '--project',
        'turbo-proj',
        '--turborepo',
      ]),
    ).toBe(0)

    const parsed = parseAppHostingYaml(readFileSync(outFile, 'utf8'))
    expect(parsed.env).toEqual(
      expect.arrayContaining([
        { availability: ['BUILD'], value: 'local:', variable: 'TURBO_CACHE' },
        { availability: ['BUILD'], value: '1', variable: 'TURBO_TELEMETRY_DISABLED' },
      ]),
    )
  })

  it('runs prune:apphosting CLI safely across marker states and --dry-run', async () => {
    const dir = makeTempDir()
    mkdirSync(path.join(dir, 'apps/web/.next/cache'), { recursive: true })
    mkdirSync(path.join(dir, 'apps/web/.next/standalone/apps/web'), { recursive: true })
    mkdirSync(path.join(dir, 'apps/web/.next/static'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/core/node_modules'), { recursive: true })
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    writeFileSync(path.join(dir, 'apps/web/.next/standalone/apps/web/server.js'), '// server')

    // Missing CNB markers -> skips quietly
    delete process.env.FIREBASE_APP_HOSTING
    delete process.env.X_GOOGLE_TARGET_PLATFORM
    delete process.env.BUILDER_OUTPUT
    expect(await runCli(['prune:apphosting', '--dir', dir, '--app-dir', 'apps/web'])).toBe(0)
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true)

    // All CNB markers set with --dry-run -> preserves everything
    process.env.FIREBASE_APP_HOSTING = '1'
    process.env.X_GOOGLE_TARGET_PLATFORM = 'fah'
    process.env.BUILDER_OUTPUT = '/tmp/builder-output'
    expect(
      await runCli([
        'prune:apphosting',
        '--dir',
        dir,
        '--app-dir',
        'apps/web',
        '--extra',
        'packages/core/node_modules',
        '--dry-run',
      ]),
    ).toBe(0)
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true)
    expect(existsSync(path.join(dir, 'packages/core/node_modules'))).toBe(true)

    // Actual prune
    expect(
      await runCli([
        'prune:apphosting',
        '--dir',
        dir,
        '--app-dir',
        'apps/web',
        '--extra',
        'packages/core/node_modules',
      ]),
    ).toBe(0)
    expect(existsSync(path.join(dir, 'apps/web/.next/cache'))).toBe(false)
    expect(existsSync(path.join(dir, 'packages/core/node_modules'))).toBe(false)
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(false)
    expect(existsSync(path.join(dir, 'apps/web/.next/standalone/apps/web/server.js'))).toBe(true)
    expect(existsSync(path.join(dir, 'apps/web/.next/static'))).toBe(true)
  })
})
