import type { App } from 'firebase-admin/app'
import type { ParameterValueType, RemoteConfigParameter } from 'firebase-admin/remote-config'
import type { GlobalAfterChangeHook } from 'payload'

import { applicationDefault } from 'firebase-admin/app'
import { getRemoteConfig } from 'firebase-admin/remote-config'

import { firebaseAdminApp } from '../lib/firebase-admin.js'

const DEFAULT_OMIT_FIELDS = new Set(['createdAt', 'globalType', 'id', 'updatedAt'])
const DEFAULT_REMOTE_CONFIG_URL_BASE = 'https://firebaseremoteconfig.googleapis.com'

export type RemoteConfigTemplateType = 'client' | 'server'

/**
 * Options for synchronizing a Payload Global document to Firebase Remote Config.
 */
export interface RemoteConfigGlobalOptions {
  /**
   * Optional Firebase Admin App instance. Uses the default app when omitted.
   */
  app?: App
  /**
   * When `true` and `previousDoc` is provided, removes Remote Config parameters whose fields
   * were cleared (`null` or `undefined`) in the updated Global document.
   * Defaults to `true`.
   */
  deleteClearedFields?: boolean
  /**
   * Optional fetch implementation used when `templateType === 'server'`.
   */
  fetchImpl?: typeof fetch
  /**
   * Optional OAuth access token provider used when `templateType === 'server'`.
   */
  getAccessToken?: () => Promise<string>
  /**
   * Custom mapper to transform the Payload Global document into a flat key/value map
   * of Remote Config parameters.
   */
  mapFields?: (
    doc: Record<string, unknown>,
  ) => Record<string, boolean | null | number | object | string | undefined>
  /**
   * Additional field names to omit from synchronization.
   * Payload metadata fields (`id`, `createdAt`, `updatedAt`, `globalType`) are always omitted by default.
   */
  omitFields?: string[]
  /**
   * Optional Remote Config parameter group name to store synced parameters under.
   */
  parameterGroup?: string
  /**
   * Optional allow-list of field names to synchronize. When provided, only these fields are synced.
   */
  pickFields?: string[]
  /**
   * Optional prefix prepended to every Remote Config parameter key.
   */
  prefix?: string
  /**
   * Target Firebase Remote Config template namespace:
   * - `'client'` (default): Client SDK template (`rc.getTemplate()` / `rc.publishTemplate()`)
   * - `'server'`: Server-side Remote Config template (`/namespaces/firebase-server/remoteConfig`)
   *   consumed by `getServerTemplate()` and `createRemoteConfigServerCache()`.
   */
  templateType?: RemoteConfigTemplateType
  /**
   * If `true`, rethrows errors instead of logging a warning and continuing. Defaults to `false`.
   */
  throwOnError?: boolean
  /**
   * Whether to call `validateTemplate` before `publishTemplate` (client template only). Defaults to `true`.
   */
  validateBeforePublish?: boolean
}

export interface MappedRemoteConfigValue {
  value: string
  valueType: ParameterValueType
}

/**
 * Converts a JavaScript value into a Firebase Remote Config parameter string value and `valueType`.
 *
 * - Booleans map to `'BOOLEAN'`
 * - Finite numbers map to `'NUMBER'`
 * - Non-null objects and arrays map to `'JSON'`
 * - Strings (and any fallback values) map to `'STRING'`
 */
export function toRemoteConfigParameterValue(value: unknown): MappedRemoteConfigValue {
  if (typeof value === 'boolean') {
    return {
      value: value ? 'true' : 'false',
      valueType: 'BOOLEAN',
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return {
      value: String(value),
      valueType: 'NUMBER',
    }
  }

  if (typeof value === 'string') {
    return {
      value,
      valueType: 'STRING',
    }
  }

  if (value !== null && typeof value === 'object') {
    return {
      value: JSON.stringify(value),
      valueType: 'JSON',
    }
  }

  return {
    value:
      typeof value === 'number' || typeof value === 'bigint' || typeof value === 'symbol'
        ? String(value)
        : '',
    valueType: 'STRING',
  }
}

function buildMappedParameters(
  doc: Record<string, unknown>,
  options: RemoteConfigGlobalOptions,
): Array<[string, MappedRemoteConfigValue]> {
  const prefix = options.prefix ?? ''
  const result: Array<[string, MappedRemoteConfigValue]> = []

  if (options.mapFields) {
    const mapped = options.mapFields(doc)
    for (const [key, val] of Object.entries(mapped)) {
      if (val === undefined || val === null) {
        continue
      }
      result.push([`${prefix}${key}`, toRemoteConfigParameterValue(val)])
    }
    return result
  }

  const omitSet = new Set(DEFAULT_OMIT_FIELDS)
  if (options.omitFields) {
    for (const field of options.omitFields) {
      omitSet.add(field)
    }
  }

  const pickSet = options.pickFields ? new Set(options.pickFields) : null

  for (const [key, val] of Object.entries(doc)) {
    if (omitSet.has(key)) {
      continue
    }
    if (pickSet && !pickSet.has(key)) {
      continue
    }
    if (val === undefined || val === null) {
      continue
    }
    result.push([`${prefix}${key}`, toRemoteConfigParameterValue(val)])
  }

  return result
}

interface ServerRemoteConfigTemplateBody {
  conditions?: unknown[]
  etag?: string
  parameterGroups?: Record<
    string,
    { description?: string; parameters?: Record<string, RemoteConfigParameter> }
  >
  parameters?: Record<string, RemoteConfigParameter>
  version?: unknown
}

async function resolveRemoteConfigAccessToken(options: RemoteConfigGlobalOptions): Promise<string> {
  if (options.getAccessToken) {
    return options.getAccessToken()
  }

  const app = options.app ?? firebaseAdminApp
  const credential = app.options.credential ?? applicationDefault()
  const tokenResult = await credential.getAccessToken()
  if (!tokenResult?.access_token) {
    throw new Error('Failed to obtain GCP OAuth access token for Firebase Remote Config.')
  }
  return tokenResult.access_token
}

function resolveRemoteConfigProjectId(options: RemoteConfigGlobalOptions): string {
  const app = options.app ?? firebaseAdminApp
  const projectId =
    app.options.projectId ||
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT
  if (!projectId) {
    throw new Error('Firebase projectId is required to publish server Remote Config templates.')
  }
  return projectId
}

function applyTemplateUpdates(
  template: ServerRemoteConfigTemplateBody,
  entries: Array<[string, MappedRemoteConfigValue]>,
  clearedKeys: string[],
  options: RemoteConfigGlobalOptions,
): void {
  let targetParameters: Record<string, RemoteConfigParameter>
  if (options.parameterGroup) {
    template.parameterGroups ??= {}
    if (!template.parameterGroups[options.parameterGroup]) {
      template.parameterGroups[options.parameterGroup] = {
        parameters: {},
      }
    }
    template.parameterGroups[options.parameterGroup].parameters ??= {}
    targetParameters = template.parameterGroups[options.parameterGroup].parameters!
  } else {
    template.parameters ??= {}
    targetParameters = template.parameters
  }

  for (const [paramKey, mapped] of entries) {
    // A parameter can only exist once across top-level parameters and parameterGroups.
    if (options.parameterGroup) {
      if (template.parameters?.[paramKey]) {
        delete template.parameters[paramKey]
      }
      if (template.parameterGroups) {
        for (const [groupName, group] of Object.entries(template.parameterGroups)) {
          if (groupName !== options.parameterGroup && group?.parameters?.[paramKey]) {
            delete group.parameters[paramKey]
          }
        }
      }
    } else if (template.parameterGroups) {
      for (const group of Object.values(template.parameterGroups)) {
        if (group?.parameters?.[paramKey]) {
          delete group.parameters[paramKey]
        }
      }
    }

    targetParameters[paramKey] = {
      ...targetParameters[paramKey],
      defaultValue: { value: mapped.value },
      valueType: mapped.valueType,
    }
  }

  for (const clearedKey of clearedKeys) {
    delete targetParameters[clearedKey]
  }
}

async function publishServerRemoteConfigTemplate(
  entries: Array<[string, MappedRemoteConfigValue]>,
  clearedKeys: string[],
  options: RemoteConfigGlobalOptions,
): Promise<void> {
  const fetchFn = options.fetchImpl ?? fetch
  const accessToken = await resolveRemoteConfigAccessToken(options)
  const projectId = resolveRemoteConfigProjectId(options)
  const baseUrl = (
    process.env.FIREBASE_REMOTE_CONFIG_URL_BASE || DEFAULT_REMOTE_CONFIG_URL_BASE
  ).replace(/\/$/, '')
  const url = `${baseUrl}/v1/projects/${encodeURIComponent(projectId)}/namespaces/firebase-server/remoteConfig`

  const getRes = await fetchFn(url, {
    headers: {
      'Accept-Encoding': 'gzip',
      Authorization: `Bearer ${accessToken}`,
    },
    method: 'GET',
  })

  let etag = '*'
  let template: ServerRemoteConfigTemplateBody = {}

  if (getRes.status === 404) {
    template = {
      conditions: [],
      parameterGroups: {},
      parameters: {},
    }
  } else if (!getRes.ok) {
    throw new Error(`Failed to fetch server Remote Config template (status ${getRes.status}).`)
  } else {
    etag = getRes.headers.get('etag') || '*'
    template = ((await getRes.json()) || {}) as ServerRemoteConfigTemplateBody
  }

  applyTemplateUpdates(template, entries, clearedKeys, options)

  const putPayload: ServerRemoteConfigTemplateBody = {
    conditions: template.conditions ?? [],
    parameterGroups: template.parameterGroups ?? {},
    parameters: template.parameters ?? {},
  }

  const putRes = await fetchFn(url, {
    body: JSON.stringify(putPayload),
    headers: {
      'Accept-Encoding': 'gzip',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'If-Match': etag,
    },
    method: 'PUT',
  })

  if (!putRes.ok) {
    throw new Error(`Failed to publish server Remote Config template (status ${putRes.status}).`)
  }
}

/**
 * Creates a Payload `GlobalAfterChangeHook` that synchronizes Global fields to Firebase Remote Config.
 *
 * Set `context.skipRemoteConfigSync = true` (on hook `context` or `req.context`) to bypass syncing.
 */
export function createRemoteConfigGlobalHook(
  options: RemoteConfigGlobalOptions = {},
): GlobalAfterChangeHook {
  const templateType: RemoteConfigTemplateType = options.templateType ?? 'client'
  const deleteClearedFields = options.deleteClearedFields !== false

  return async ({ context, doc, previousDoc, req }) => {
    if (context?.skipRemoteConfigSync || req?.context?.skipRemoteConfigSync) {
      return doc
    }

    if (!doc || typeof doc !== 'object') {
      return doc
    }

    const entries = buildMappedParameters(doc as Record<string, unknown>, options)
    const activeKeySet = new Set(entries.map(([key]) => key))
    const clearedKeys: string[] = []

    if (deleteClearedFields && previousDoc && typeof previousDoc === 'object') {
      const prevEntries = buildMappedParameters(previousDoc as Record<string, unknown>, options)
      for (const [prevKey] of prevEntries) {
        if (!activeKeySet.has(prevKey)) {
          clearedKeys.push(prevKey)
        }
      }
    }

    if (entries.length === 0 && clearedKeys.length === 0) {
      return doc
    }

    try {
      if (templateType === 'server') {
        await publishServerRemoteConfigTemplate(entries, clearedKeys, options)
      } else {
        const rc = options.app ? getRemoteConfig(options.app) : getRemoteConfig()
        const template = await rc.getTemplate()

        applyTemplateUpdates(
          template as unknown as ServerRemoteConfigTemplateBody,
          entries,
          clearedKeys,
          options,
        )

        const templateToPublish =
          options.validateBeforePublish !== false ? await rc.validateTemplate(template) : template

        await rc.publishTemplate(templateToPublish)
      }
    } catch (error) {
      if (options.throwOnError) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      req?.payload?.logger?.warn(
        `[plugin-firebase] Failed to sync Global to Firebase Remote Config: ${message}`,
      )
    }

    return doc
  }
}
