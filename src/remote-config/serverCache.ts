import type { App } from 'firebase-admin/app'
import type {
  DefaultConfig,
  EvaluationContext,
  RemoteConfigParameter,
  RemoteConfigTemplate,
  ServerConfig,
  ServerTemplate,
  Value,
  ValueSource,
} from 'firebase-admin/remote-config'

import { getRemoteConfig } from 'firebase-admin/remote-config'

import '../lib/firebase-admin.js'
import type { RemoteConfigTemplateType } from './syncGlobal.js'

const DEFAULT_TTL_MS = 300_000
const DEFAULT_SWR_MS = 60_000

/**
 * Options for the server-side Firebase Remote Config cache.
 *
 * Note: Firebase Remote Config server-side fetches are usage-priced starting September 1, 2026
 * ($0.06 per 10K fetches above 100K/day). Caching with TTL, stale-while-revalidate, and
 * single-flight request deduplication prevents redundant `template.load()` calls under load.
 */
export interface RemoteConfigServerCacheOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * In-app default parameter values used when parameters are missing remotely.
   */
  defaultConfig?: DefaultConfig
  /**
   * Optional injectable template loader (primarily for testing).
   */
  loadTemplate?: () => Promise<ServerTemplate>
  /**
   * Optional callback invoked if a background stale-while-revalidate refresh fails.
   */
  onBackgroundError?: (error: unknown) => void
  /**
   * Grace window in milliseconds after `ttlMs` during which stale values are served immediately
   * while a single-flight background refresh updates the cache. Defaults to `60_000` (1 minute).
   */
  staleWhileRevalidateMs?: number
  /**
   * Which Firebase Remote Config template namespace to fetch when `loadTemplate` is not provided:
   * - `'server'` (default): Server-side Remote Config template (`rc.getServerTemplate()`)
   * - `'client'`: Client Remote Config template (`rc.getTemplate()`), adapted into `ServerConfig`.
   */
  templateType?: RemoteConfigTemplateType
  /**
   * Cache Time-To-Live in milliseconds before a template is considered stale.
   * Defaults to `300_000` (5 minutes).
   */
  ttlMs?: number
}

export interface RemoteConfigServerCacheStats {
  deduplicated: number
  hits: number
  isCached: boolean
  isRefreshing: boolean
  loadedAt: null | number
  loads: number
  misses: number
  staleHits: number
}

export interface RemoteConfigServerCache {
  /**
   * Evaluates the cached Remote Config server template for an optional evaluation context.
   */
  evaluate: (context?: EvaluationContext) => Promise<ServerConfig>
  /**
   * Reads a boolean parameter from the cached Remote Config server template.
   */
  getBoolean: (key: string, context?: EvaluationContext) => Promise<boolean>
  /**
   * Reads and parses a JSON parameter from the cached Remote Config server template.
   */
  getJSON: <T = unknown>(key: string, context?: EvaluationContext) => Promise<T>
  /**
   * Reads a numeric parameter from the cached Remote Config server template.
   */
  getNumber: (key: string, context?: EvaluationContext) => Promise<number>
  /**
   * Returns current cache hit/miss/load statistics.
   */
  getStats: () => RemoteConfigServerCacheStats
  /**
   * Reads a string parameter from the cached Remote Config server template.
   */
  getString: (key: string, context?: EvaluationContext) => Promise<string>
  /**
   * Invalidates the cached template so the next read fetches a fresh template.
   */
  invalidate: () => void
  /**
   * Forces a single-flight refresh of the cached Remote Config server template.
   */
  refresh: () => Promise<ServerTemplate>
}

const TRUTHY_BOOLEAN_VALUES = new Set(['1', 'on', 't', 'true', 'y', 'yes'])

function createRemoteConfigValue(raw: string, source: ValueSource): Value {
  return {
    asBoolean: () => TRUTHY_BOOLEAN_VALUES.has(raw.trim().toLowerCase()),
    asNumber: () => {
      if (source === 'static') {
        return 0
      }
      const num = Number(raw)
      return Number.isNaN(num) ? 0 : num
    },
    asString: () => raw,
    getSource: () => source,
  }
}

function adaptClientTemplateToServerTemplate(
  template: RemoteConfigTemplate,
  defaultConfig?: DefaultConfig,
): ServerTemplate {
  const collected: Record<string, Value> = {}

  if (defaultConfig) {
    for (const [key, val] of Object.entries(defaultConfig)) {
      collected[key] = createRemoteConfigValue(String(val), 'default')
    }
  }

  const applyParameters = (params?: Record<string, RemoteConfigParameter>) => {
    if (!params) {
      return
    }
    for (const [key, param] of Object.entries(params)) {
      const def = param?.defaultValue
      if (def && 'value' in def && typeof def.value === 'string') {
        collected[key] = createRemoteConfigValue(def.value, 'remote')
      }
    }
  }

  applyParameters(template.parameters)
  if (template.parameterGroups) {
    for (const group of Object.values(template.parameterGroups)) {
      applyParameters(group?.parameters)
    }
  }

  const serverConfig: ServerConfig = {
    getAll: () => ({ ...collected }),
    getBoolean: (key: string) => serverConfig.getValue(key).asBoolean(),
    getNumber: (key: string) => serverConfig.getValue(key).asNumber(),
    getString: (key: string) => serverConfig.getValue(key).asString(),
    getValue: (key: string) => collected[key] ?? createRemoteConfigValue('', 'static'),
  }

  const adaptedTemplate: ServerTemplate = {
    evaluate: () => serverConfig,
    load: () => Promise.resolve(),
    set: () => undefined,
    toJSON: () => ({
      conditions: [],
      etag: template.etag,
      parameters: template.parameters ?? {},
      version: template.version,
    }),
  }

  return adaptedTemplate
}

/**
 * Creates a server-side Remote Config cache with TTL, stale-while-revalidate,
 * and single-flight deduplication (`inFlightPromise` shared across concurrent callers).
 *
 * Remote Config is usage-priced since September 1, 2026 ($0.06/10K fetches above 100K/day),
 * making server-side caching and single-flight deduplication essential in production.
 */
export function createRemoteConfigServerCache(
  options: RemoteConfigServerCacheOptions = {},
): RemoteConfigServerCache {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const staleWhileRevalidateMs = options.staleWhileRevalidateMs ?? DEFAULT_SWR_MS
  const templateType: RemoteConfigTemplateType = options.templateType ?? 'server'

  let cachedTemplate: null | ServerTemplate = null
  let loadedAt = 0
  let inFlightPromise: null | Promise<ServerTemplate> = null
  let generation = 0

  const stats = {
    deduplicated: 0,
    hits: 0,
    loads: 0,
    misses: 0,
    staleHits: 0,
  }

  async function refresh(): Promise<ServerTemplate> {
    if (inFlightPromise) {
      stats.deduplicated += 1
      return inFlightPromise
    }

    const activeGeneration = generation

    const promise = (async () => {
      try {
        let template: ServerTemplate
        if (options.loadTemplate) {
          template = await options.loadTemplate()
        } else if (templateType === 'client') {
          const rc = options.app ? getRemoteConfig(options.app) : getRemoteConfig()
          const clientTemplate = await rc.getTemplate()
          template = adaptClientTemplateToServerTemplate(clientTemplate, options.defaultConfig)
        } else if (cachedTemplate) {
          await cachedTemplate.load()
          template = cachedTemplate
        } else {
          const rc = options.app ? getRemoteConfig(options.app) : getRemoteConfig()
          template = await rc.getServerTemplate(
            options.defaultConfig ? { defaultConfig: options.defaultConfig } : undefined,
          )
        }

        if (activeGeneration === generation) {
          cachedTemplate = template
          loadedAt = Date.now()
          stats.loads += 1
        }

        return template
      } finally {
        if (activeGeneration === generation) {
          inFlightPromise = null
        }
      }
    })()

    inFlightPromise = promise
    return promise
  }

  async function getTemplate(): Promise<ServerTemplate> {
    if (cachedTemplate !== null && loadedAt > 0) {
      const age = Date.now() - loadedAt
      if (age < ttlMs) {
        stats.hits += 1
        return cachedTemplate
      }

      if (age < ttlMs + staleWhileRevalidateMs) {
        stats.staleHits += 1
        void refresh().catch((error: unknown) => {
          options.onBackgroundError?.(error)
        })
        return cachedTemplate
      }
    }

    stats.misses += 1
    return refresh()
  }

  async function evaluate(context?: EvaluationContext): Promise<ServerConfig> {
    const template = await getTemplate()
    return template.evaluate(context)
  }

  async function getBoolean(key: string, context?: EvaluationContext): Promise<boolean> {
    const config = await evaluate(context)
    return config.getBoolean(key)
  }

  async function getNumber(key: string, context?: EvaluationContext): Promise<number> {
    const config = await evaluate(context)
    return config.getNumber(key)
  }

  async function getString(key: string, context?: EvaluationContext): Promise<string> {
    const config = await evaluate(context)
    return config.getString(key)
  }

  async function getJSON<T = unknown>(key: string, context?: EvaluationContext): Promise<T> {
    const raw = await getString(key, context)
    try {
      return JSON.parse(raw) as T
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Failed to parse Remote Config JSON parameter "${key}": ${message}`, {
        cause: error,
      })
    }
  }

  function invalidate(): void {
    generation += 1
    cachedTemplate = null
    loadedAt = 0
    inFlightPromise = null
  }

  function getStats(): RemoteConfigServerCacheStats {
    return {
      deduplicated: stats.deduplicated,
      hits: stats.hits,
      isCached: cachedTemplate !== null,
      isRefreshing: inFlightPromise !== null,
      loadedAt: loadedAt > 0 ? loadedAt : null,
      loads: stats.loads,
      misses: stats.misses,
      staleHits: stats.staleHits,
    }
  }

  return {
    evaluate,
    getBoolean,
    getJSON,
    getNumber,
    getStats,
    getString,
    invalidate,
    refresh,
  }
}
