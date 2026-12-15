import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export {
  type FirebaseServerConfig,
  type FirebaseWebappConfig,
  parseFirebaseConfig,
  parseFirebaseWebappConfig,
  type ResolvedFirebaseEnv,
  resolveFirebaseEnv,
} from './webappConfig.js'

export type AppHostingAvailability = 'BUILD' | 'RUNTIME'

export interface AppHostingRunConfig {
  concurrency?: number
  cpu?: number
  maxInstances?: number
  memoryMiB?: number
  minInstances?: number
}

export interface AppHostingEnvEntry {
  availability?: AppHostingAvailability[]
  secret?: string
  value?: string
  variable: string
}

export interface AppHostingYamlConfig {
  env?: AppHostingEnvEntry[]
  runConfig?: AppHostingRunConfig
}

export interface LoadAppHostingEnvOptions {
  /**
   * Directory containing `apphosting.yaml` / `apphosting.emulator.yaml`. Defaults to `process.cwd()`.
   */
  cwd?: string
  /**
   * Ordered list of YAML files to load (later files override earlier ones).
   * Defaults to `['apphosting.yaml', 'apphosting.emulator.yaml']`.
   */
  files?: string[]
  /**
   * When `true`, overwrites already-set `process.env` variables. Defaults to `false`.
   */
  override?: boolean
  /**
   * Optional App Hosting phase filter (`'BUILD'` or `'RUNTIME'`).
   * Entries with an `availability` array are only applied if they include `phase`.
   */
  phase?: AppHostingAvailability
}

export interface LoadAppHostingEnvResult {
  appliedKeys: string[]
  loadedFiles: string[]
  missingSecrets: string[]
  parsed: AppHostingYamlConfig
}

function stripYamlComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble
    } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
      return line.slice(0, i)
    }
  }
  return line
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1)
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    return inner.replace(/''/g, "'")
  }
  return trimmed
}

function parseAvailabilityList(raw: string): AppHostingAvailability[] {
  const cleaned = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  return cleaned
    .split(',')
    .map((item) => unquoteYamlScalar(item).toUpperCase())
    .filter((item): item is AppHostingAvailability => item === 'BUILD' || item === 'RUNTIME')
}

function parseKeyValuePair(text: string): { key: string; value: string } | null {
  const colonIdx = text.indexOf(':')
  if (colonIdx === -1) {
    return null
  }
  const key = text.slice(0, colonIdx).trim()
  const value = text.slice(colonIdx + 1).trim()
  if (!key) {
    return null
  }
  return { key, value }
}

/**
 * Zero-dependency parser for Firebase App Hosting `apphosting.yaml` and `apphosting.emulator.yaml` files.
 */
export function parseAppHostingYaml(yamlContent: string): AppHostingYamlConfig {
  const config: AppHostingYamlConfig = {}
  const envEntries: AppHostingEnvEntry[] = []
  const runConfig: AppHostingRunConfig = {}

  let section: 'env' | 'other' | 'runConfig' | null = null
  let currentEntry: null | Partial<AppHostingEnvEntry> = null
  let inAvailabilityList = false

  const flushEntry = () => {
    if (currentEntry?.variable) {
      envEntries.push(currentEntry as AppHostingEnvEntry)
    }
    currentEntry = null
    inAvailabilityList = false
  }

  const lines = yamlContent.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = stripYamlComment(rawLine).replace(/\s+$/, '')
    if (!line.trim()) {
      continue
    }

    const indent = line.length - line.trimStart().length
    const trimmed = line.trim()

    if (indent === 0 && !trimmed.startsWith('-')) {
      flushEntry()
      const pair = parseKeyValuePair(trimmed)
      if (pair?.key === 'runConfig') {
        section = 'runConfig'
      } else if (pair?.key === 'env') {
        section = 'env'
      } else {
        section = 'other'
      }
      continue
    }

    if (section === 'runConfig') {
      const pair = parseKeyValuePair(trimmed)
      if (pair) {
        const num = Number(unquoteYamlScalar(pair.value))
        if (Number.isFinite(num)) {
          if (
            pair.key === 'concurrency' ||
            pair.key === 'cpu' ||
            pair.key === 'maxInstances' ||
            pair.key === 'memoryMiB' ||
            pair.key === 'minInstances'
          ) {
            runConfig[pair.key] = num
          }
        }
      }
      continue
    }

    if (section === 'env') {
      if (trimmed.startsWith('- ')) {
        const afterDash = trimmed.slice(2).trim()
        if (inAvailabilityList && !afterDash.includes(':')) {
          const av = unquoteYamlScalar(afterDash).toUpperCase()
          if ((av === 'BUILD' || av === 'RUNTIME') && currentEntry) {
            currentEntry.availability = [...(currentEntry.availability ?? []), av]
          }
          continue
        }

        flushEntry()
        currentEntry = {}
        const pair = parseKeyValuePair(afterDash)
        if (pair) {
          applyEnvField(currentEntry, pair.key, pair.value)
          inAvailabilityList = pair.key === 'availability' && pair.value === ''
        }
        continue
      }

      if (inAvailabilityList && trimmed.startsWith('-')) {
        const av = unquoteYamlScalar(trimmed.slice(1)).toUpperCase()
        if ((av === 'BUILD' || av === 'RUNTIME') && currentEntry) {
          currentEntry.availability = [...(currentEntry.availability ?? []), av]
        }
        continue
      }

      const pair = parseKeyValuePair(trimmed)
      if (pair && currentEntry) {
        inAvailabilityList = pair.key === 'availability' && pair.value === ''
        applyEnvField(currentEntry, pair.key, pair.value)
      }
    }
  }

  flushEntry()

  if (Object.keys(runConfig).length > 0) {
    config.runConfig = runConfig
  }
  if (envEntries.length > 0) {
    config.env = envEntries
  }

  return config
}

function applyEnvField(entry: Partial<AppHostingEnvEntry>, key: string, rawValue: string): void {
  if (key === 'variable') {
    entry.variable = unquoteYamlScalar(rawValue)
  } else if (key === 'value') {
    entry.value = unquoteYamlScalar(rawValue)
  } else if (key === 'secret') {
    entry.secret = unquoteYamlScalar(rawValue)
  } else if (key === 'availability' && rawValue.trim()) {
    entry.availability = parseAvailabilityList(rawValue)
  }
}

/**
 * Loads environment variables defined in `apphosting.yaml` and optional local override files
 * (such as `apphosting.emulator.yaml`) into `process.env`.
 */
export function loadAppHostingEnv(options: LoadAppHostingEnvOptions = {}): LoadAppHostingEnvResult {
  const cwd = options.cwd ?? process.cwd()
  const files = options.files ?? ['apphosting.yaml', 'apphosting.emulator.yaml']
  const override = options.override ?? false

  const loadedFiles: string[] = []
  const mergedEnv = new Map<string, AppHostingEnvEntry>()
  let mergedRunConfig: AppHostingRunConfig | undefined

  for (const relFile of files) {
    const filePath = path.isAbsolute(relFile) ? relFile : path.resolve(cwd, relFile)
    if (!existsSync(filePath)) {
      continue
    }
    const content = readFileSync(filePath, 'utf8')
    const parsed = parseAppHostingYaml(content)
    loadedFiles.push(filePath)

    if (parsed.runConfig) {
      mergedRunConfig = { ...mergedRunConfig, ...parsed.runConfig }
    }

    for (const entry of parsed.env ?? []) {
      mergedEnv.set(entry.variable, entry)
    }
  }

  const appliedKeys: string[] = []
  const missingSecrets: string[] = []

  for (const entry of mergedEnv.values()) {
    if (
      options.phase &&
      entry.availability?.length &&
      !entry.availability.includes(options.phase)
    ) {
      continue
    }

    if (entry.value !== undefined) {
      if (override || process.env[entry.variable] === undefined) {
        process.env[entry.variable] = entry.value
        appliedKeys.push(entry.variable)
      }
    } else if (entry.secret && process.env[entry.variable] === undefined) {
      missingSecrets.push(entry.variable)
    }
  }

  return {
    appliedKeys,
    loadedFiles,
    missingSecrets,
    parsed: {
      ...(mergedRunConfig ? { runConfig: mergedRunConfig } : {}),
      ...(mergedEnv.size > 0 ? { env: Array.from(mergedEnv.values()) } : {}),
    },
  }
}
