import type { PayloadRequest, SanitizedGlobalConfig } from 'payload'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createRemoteConfigGlobalHook,
  createRemoteConfigServerCache,
  toRemoteConfigParameterValue,
} from '../remote-config/index.js'

const mockGetTemplate = vi.fn()
const mockValidateTemplate = vi.fn()
const mockPublishTemplate = vi.fn()
const mockGetServerTemplate = vi.fn()

vi.mock('firebase-admin/remote-config', () => ({
  getRemoteConfig: () => ({
    getServerTemplate: mockGetServerTemplate,
    getTemplate: mockGetTemplate,
    publishTemplate: mockPublishTemplate,
    validateTemplate: mockValidateTemplate,
  }),
}))

describe('Firebase Remote Config helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('toRemoteConfigParameterValue', () => {
    it('maps booleans, finite numbers, objects/arrays, and strings to Remote Config value types', () => {
      expect(toRemoteConfigParameterValue(true)).toEqual({
        value: 'true',
        valueType: 'BOOLEAN',
      })
      expect(toRemoteConfigParameterValue(false)).toEqual({
        value: 'false',
        valueType: 'BOOLEAN',
      })
      expect(toRemoteConfigParameterValue(42)).toEqual({
        value: '42',
        valueType: 'NUMBER',
      })
      expect(toRemoteConfigParameterValue(3.14)).toEqual({
        value: '3.14',
        valueType: 'NUMBER',
      })
      expect(toRemoteConfigParameterValue({ darkMode: true, maxItems: 5 })).toEqual({
        value: '{"darkMode":true,"maxItems":5}',
        valueType: 'JSON',
      })
      expect(toRemoteConfigParameterValue(['a', 'b'])).toEqual({
        value: '["a","b"]',
        valueType: 'JSON',
      })
      expect(toRemoteConfigParameterValue('hello')).toEqual({
        value: 'hello',
        valueType: 'STRING',
      })
      expect(toRemoteConfigParameterValue(Number.NaN)).toEqual({
        value: 'NaN',
        valueType: 'STRING',
      })
      expect(toRemoteConfigParameterValue(null)).toEqual({
        value: '',
        valueType: 'STRING',
      })
    })
  })

  describe('createRemoteConfigGlobalHook', () => {
    it('skips syncing when skipRemoteConfigSync is set on context or req.context', async () => {
      const hook = createRemoteConfigGlobalHook()
      const doc = { id: '1', maintenanceMode: true }

      await hook({
        context: { skipRemoteConfigSync: true },
        data: doc,
        doc,
        global: {} as SanitizedGlobalConfig,
        previousDoc: doc,
        req: { context: {} } as PayloadRequest,
      })

      await hook({
        context: {},
        data: doc,
        doc,
        global: {} as SanitizedGlobalConfig,
        previousDoc: doc,
        req: { context: { skipRemoteConfigSync: true } } as unknown as PayloadRequest,
      })

      expect(mockGetTemplate).not.toHaveBeenCalled()
      expect(mockPublishTemplate).not.toHaveBeenCalled()
    })

    it('syncs Global fields while omitting Payload metadata and validating before publish', async () => {
      const template = {
        conditions: [],
        etag: 'etag-1',
        parameterGroups: {},
        parameters: {
          existingFlag: {
            conditionalValues: { beta: { value: 'true' } },
            defaultValue: { value: 'false' },
            description: 'Keep existing conditions',
            valueType: 'BOOLEAN',
          },
        },
      }
      mockGetTemplate.mockResolvedValueOnce(template)
      mockValidateTemplate.mockImplementationOnce((tpl) => Promise.resolve(tpl))
      mockPublishTemplate.mockResolvedValueOnce(template)

      const hook = createRemoteConfigGlobalHook({
        omitFields: ['internalNotes'],
        prefix: 'app_',
      })

      const doc = {
        id: 'global-settings',
        createdAt: '2026-01-01T00:00:00.000Z',
        globalType: 'settings',
        internalNotes: 'secret',
        maintenanceMode: true,
        maxUploadMb: 25,
        theme: { accent: '#000' },
        updatedAt: '2026-01-02T00:00:00.000Z',
        welcomeBanner: 'Hello',
      }

      const result = await hook({
        context: {},
        data: doc,
        doc,
        global: {} as SanitizedGlobalConfig,
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(result).toBe(doc)
      expect(mockValidateTemplate).toHaveBeenCalledTimes(1)
      expect(mockPublishTemplate).toHaveBeenCalledTimes(1)
      expect(template.parameters).toMatchObject({
        app_maintenanceMode: { defaultValue: { value: 'true' }, valueType: 'BOOLEAN' },
        app_maxUploadMb: { defaultValue: { value: '25' }, valueType: 'NUMBER' },
        app_theme: { defaultValue: { value: '{"accent":"#000"}' }, valueType: 'JSON' },
        app_welcomeBanner: { defaultValue: { value: 'Hello' }, valueType: 'STRING' },
        existingFlag: {
          conditionalValues: { beta: { value: 'true' } },
          description: 'Keep existing conditions',
        },
      })
      expect(template.parameters).not.toHaveProperty('app_id')
      expect(template.parameters).not.toHaveProperty('app_createdAt')
      expect(template.parameters).not.toHaveProperty('app_updatedAt')
      expect(template.parameters).not.toHaveProperty('app_globalType')
      expect(template.parameters).not.toHaveProperty('app_internalNotes')
    })

    it('writes parameters into parameterGroup and respects pickFields and mapFields', async () => {
      const template = {
        conditions: [],
        etag: 'etag-2',
        parameterGroups: {},
        parameters: {
          featureA: { defaultValue: { value: 'false' }, valueType: 'BOOLEAN' },
        },
      }
      mockGetTemplate.mockResolvedValueOnce(template)
      mockPublishTemplate.mockResolvedValueOnce(template)

      const hook = createRemoteConfigGlobalHook({
        mapFields: (d) => ({ featureA: Boolean(d.enabled) }),
        parameterGroup: 'feature_flags',
        validateBeforePublish: false,
      })

      await hook({
        context: {},
        data: {},
        doc: { enabled: true },
        global: {} as SanitizedGlobalConfig,
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(mockValidateTemplate).not.toHaveBeenCalled()
      expect(mockPublishTemplate).toHaveBeenCalledTimes(1)
      expect(template.parameters).not.toHaveProperty('featureA')
      expect(template.parameterGroups).toEqual({
        feature_flags: {
          parameters: {
            featureA: {
              defaultValue: { value: 'true' },
              valueType: 'BOOLEAN',
            },
          },
        },
      })

      const template2 = {
        conditions: [],
        etag: 'etag-3',
        parameterGroups: {},
        parameters: {},
      }
      mockGetTemplate.mockResolvedValueOnce(template2)
      mockValidateTemplate.mockResolvedValueOnce(template2)
      mockPublishTemplate.mockResolvedValueOnce(template2)

      const pickHook = createRemoteConfigGlobalHook({
        pickFields: ['onlyThis'],
      })
      await pickHook({
        context: {},
        data: {},
        doc: { ignored: 'no', onlyThis: 'yes' },
        global: {} as SanitizedGlobalConfig,
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })

      expect(Object.keys(template2.parameters)).toEqual(['onlyThis'])
    })

    it('logs warning by default on error and rethrows when throwOnError is true', async () => {
      mockGetTemplate.mockRejectedValueOnce(new Error('RC unavailable'))
      const warnSpy = vi.fn()

      const warnHook = createRemoteConfigGlobalHook()
      const doc = { flag: true }

      await expect(
        warnHook({
          context: {},
          data: doc,
          doc,
          global: {} as SanitizedGlobalConfig,
          previousDoc: {},
          req: {
            context: {},
            payload: { logger: { warn: warnSpy } },
          } as unknown as PayloadRequest,
        }),
      ).resolves.toBe(doc)

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('RC unavailable'))

      mockGetTemplate.mockRejectedValueOnce(new Error('Fatal RC error'))
      const strictHook = createRemoteConfigGlobalHook({ throwOnError: true })

      await expect(
        strictHook({
          context: {},
          data: doc,
          doc,
          global: {} as SanitizedGlobalConfig,
          previousDoc: {},
          req: { context: {} } as PayloadRequest,
        }),
      ).rejects.toThrow('Fatal RC error')
    })

    it('deletes cleared fields on update and supports publishing to server Remote Config template', async () => {
      const template = {
        conditions: [],
        etag: 'etag-clear',
        parameterGroups: {},
        parameters: {
          app_keepFlag: { defaultValue: { value: 'hello' }, valueType: 'STRING' },
          app_staleFlag: { defaultValue: { value: 'true' }, valueType: 'BOOLEAN' },
        },
      }
      mockGetTemplate.mockResolvedValueOnce(template)
      mockValidateTemplate.mockImplementationOnce((tpl) => Promise.resolve(tpl))
      mockPublishTemplate.mockResolvedValueOnce(template)

      const clientHook = createRemoteConfigGlobalHook({ prefix: 'app_' })
      await clientHook({
        context: {},
        data: { keepFlag: 'hello', staleFlag: null },
        doc: { keepFlag: 'hello', staleFlag: null },
        global: {} as SanitizedGlobalConfig,
        previousDoc: { keepFlag: 'hello', staleFlag: true },
        req: { context: {} } as PayloadRequest,
      })

      expect(template.parameters).not.toHaveProperty('app_staleFlag')
      expect(template.parameters.app_keepFlag).toMatchObject({ defaultValue: { value: 'hello' } })

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ parameters: { oldFlag: { defaultValue: { value: '1' } } } }),
            {
              headers: { etag: '"srv-etag-1"' },
              status: 200,
            },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ parameters: {} }), { status: 200 }))

      const serverHook = createRemoteConfigGlobalHook({
        app: { options: { projectId: 'proj-rc-1' } } as never,
        fetchImpl: fetchMock as unknown as typeof fetch,
        getAccessToken: () => Promise.resolve('oauth-tok-1'),
        templateType: 'server',
      })

      await serverHook({
        context: {},
        data: { oldFlag: null, serverBanner: 'Live' },
        doc: { oldFlag: null, serverBanner: 'Live' },
        global: {} as SanitizedGlobalConfig,
        previousDoc: { oldFlag: '1', serverBanner: 'Old' },
        req: { context: {} } as PayloadRequest,
      })

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        'https://firebaseremoteconfig.googleapis.com/v1/projects/proj-rc-1/namespaces/firebase-server/remoteConfig',
      )
      const putInit = fetchMock.mock.calls[1]?.[1] as RequestInit
      expect((putInit.headers as Record<string, string>)['If-Match']).toBe('"srv-etag-1"')
      const sentBody = JSON.parse(putInit.body as string) as { parameters: Record<string, unknown> }
      expect(sentBody.parameters.serverBanner).toEqual({
        defaultValue: { value: 'Live' },
        valueType: 'STRING',
      })
      expect(sentBody.parameters).not.toHaveProperty('oldFlag')

      // Initial publish when server template does not exist yet (404) uses If-Match: *
      const initFetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 }),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ parameters: {} }), { status: 200 }))

      const initServerHook = createRemoteConfigGlobalHook({
        app: { options: { projectId: 'proj-rc-new' } } as never,
        fetchImpl: initFetchMock as unknown as typeof fetch,
        getAccessToken: () => Promise.resolve('oauth-tok-2'),
        templateType: 'server',
      })
      await initServerHook({
        context: {},
        data: { firstFlag: true },
        doc: { firstFlag: true },
        global: {} as SanitizedGlobalConfig,
        previousDoc: {},
        req: { context: {} } as PayloadRequest,
      })
      const initPutInit = initFetchMock.mock.calls[1]?.[1] as RequestInit
      expect((initPutInit.headers as Record<string, string>)['If-Match']).toBe('*')
    })

    it('deletes null values returned from mapFields and removes parameters moved across groups', async () => {
      const template: {
        conditions: unknown[]
        etag: string
        parameterGroups: Record<string, { parameters: Record<string, unknown> }>
        parameters: Record<string, unknown>
      } = {
        conditions: [],
        etag: 'etag-move',
        parameterGroups: {
          old_group: {
            parameters: {
              movedParam: { defaultValue: { value: 'old' }, valueType: 'STRING' },
            },
          },
        },
        parameters: {
          clearedByMapper: { defaultValue: { value: 'stale' }, valueType: 'STRING' },
        },
      }
      mockGetTemplate.mockResolvedValueOnce(template)
      mockValidateTemplate.mockImplementationOnce((tpl) => Promise.resolve(tpl))
      mockPublishTemplate.mockResolvedValueOnce(template)

      const hook = createRemoteConfigGlobalHook({
        mapFields: (d) => ({
          clearedByMapper: (d.clearedByMapper as null | string) ?? null,
          movedParam: d.movedParam as string,
        }),
        parameterGroup: 'new_group',
      })

      await hook({
        context: {},
        data: {},
        doc: { clearedByMapper: null, movedParam: 'updated' },
        global: {} as SanitizedGlobalConfig,
        previousDoc: { clearedByMapper: 'stale', movedParam: 'old' },
        req: { context: {} } as PayloadRequest,
      })

      expect(template.parameterGroups.old_group.parameters).not.toHaveProperty('movedParam')
      expect(template.parameterGroups.new_group.parameters).toMatchObject({
        movedParam: { defaultValue: { value: 'updated' }, valueType: 'STRING' },
      })
      expect(template.parameterGroups.new_group.parameters).not.toHaveProperty('clearedByMapper')
    })
  })

  describe('createRemoteConfigServerCache', () => {
    it('deduplicates concurrent loads with single-flight inFlightPromise', async () => {
      let resolveLoad!: () => void
      const mockConfig = {
        getAll: () => ({}),
        getBoolean: (k: string) => k === 'flag',
        getNumber: () => 99,
        getString: (k: string) => (k === 'jsonKey' ? '{"ok":true}' : 'hello'),
        getValue: vi.fn(),
      }
      const mockTemplate = {
        evaluate: vi.fn(() => mockConfig),
        load: vi.fn(),
        set: vi.fn(),
        toJSON: vi.fn(),
      }

      mockGetServerTemplate.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLoad = () => resolve(mockTemplate)
          }),
      )

      const cache = createRemoteConfigServerCache({
        defaultConfig: { flag: false },
      })

      const p1 = cache.getBoolean('flag')
      const p2 = cache.getNumber('num')
      const p3 = cache.getString('str')
      const p4 = cache.getJSON<{ ok: boolean }>('jsonKey')

      expect(cache.getStats().isRefreshing).toBe(true)
      expect(mockGetServerTemplate).toHaveBeenCalledTimes(1)
      expect(mockGetServerTemplate).toHaveBeenCalledWith({ defaultConfig: { flag: false } })

      resolveLoad()

      const [b, n, s, j] = await Promise.all([p1, p2, p3, p4])
      expect(b).toBe(true)
      expect(n).toBe(99)
      expect(s).toBe('hello')
      expect(j).toEqual({ ok: true })

      const stats = cache.getStats()
      expect(stats.loads).toBe(1)
      expect(stats.deduplicated).toBe(3)
      expect(stats.isCached).toBe(true)
      expect(stats.isRefreshing).toBe(false)
    })

    it('supports TTL hits, stale-while-revalidate background refresh, hard expiry, and invalidate()', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'))

      let version = 1
      const loadTemplate = vi.fn(() => {
        const currentVersion = version
        return Promise.resolve({
          evaluate: () => ({
            getAll: () => ({}),
            getBoolean: () => currentVersion > 1,
            getNumber: () => currentVersion,
            getString: () => `v${currentVersion}`,
            getValue: vi.fn(),
          }),
          load: vi.fn(),
          set: vi.fn(),
          toJSON: vi.fn(),
        })
      })

      const cache = createRemoteConfigServerCache({
        loadTemplate,
        staleWhileRevalidateMs: 5_000,
        ttlMs: 10_000,
      })

      // Cold miss -> v1
      expect(await cache.getNumber('version')).toBe(1)
      expect(loadTemplate).toHaveBeenCalledTimes(1)

      // Within TTL -> cache hit, no reload
      vi.advanceTimersByTime(5_000)
      expect(await cache.getNumber('version')).toBe(1)
      expect(loadTemplate).toHaveBeenCalledTimes(1)
      expect(cache.getStats().hits).toBe(1)

      // Within SWR window (age = 12s, ttl = 10s, swr = 5s) -> returns stale v1, triggers background refresh to v2
      version = 2
      vi.advanceTimersByTime(7_000)
      expect(await cache.getNumber('version')).toBe(1)
      expect(cache.getStats().staleHits).toBe(1)

      // Flush background promise
      await vi.advanceTimersByTimeAsync(0)
      expect(loadTemplate).toHaveBeenCalledTimes(2)
      expect(await cache.getNumber('version')).toBe(2)

      // Past TTL + SWR window -> synchronous refresh to v3
      version = 3
      vi.advanceTimersByTime(20_000)
      expect(await cache.getNumber('version')).toBe(3)
      expect(loadTemplate).toHaveBeenCalledTimes(3)

      // Invalidate forces immediate miss on next read
      version = 4
      cache.invalidate()
      expect(cache.getStats().isCached).toBe(false)
      expect(await cache.getNumber('version')).toBe(4)
      expect(loadTemplate).toHaveBeenCalledTimes(4)
    })

    it('throws descriptive error when getJSON encounters invalid JSON', async () => {
      const cache = createRemoteConfigServerCache({
        loadTemplate: () =>
          Promise.resolve({
            evaluate: () => ({
              getAll: () => ({}),
              getBoolean: () => false,
              getNumber: () => 0,
              getString: () => '{bad json',
              getValue: vi.fn(),
            }),
            load: vi.fn(),
            set: vi.fn(),
            toJSON: vi.fn(),
          }),
      })

      await expect(cache.getJSON('broken_config')).rejects.toThrow(
        'Failed to parse Remote Config JSON parameter "broken_config"',
      )
    })

    it('supports reading from the client Remote Config template when templateType is client', async () => {
      mockGetTemplate.mockResolvedValueOnce({
        etag: 'client-etag-1',
        parameterGroups: {
          ui: {
            parameters: {
              banner: { defaultValue: { value: 'Hello Client' }, valueType: 'STRING' },
            },
          },
        },
        parameters: {
          darkMode: { defaultValue: { value: 'true' }, valueType: 'BOOLEAN' },
          limit: { defaultValue: { value: '25' }, valueType: 'NUMBER' },
        },
      })

      const cache = createRemoteConfigServerCache({
        defaultConfig: { fallbackKey: 'fallback' },
        templateType: 'client',
      })

      expect(await cache.getBoolean('darkMode')).toBe(true)
      expect(await cache.getNumber('limit')).toBe(25)
      expect(await cache.getString('banner')).toBe('Hello Client')
      expect(await cache.getString('fallbackKey')).toBe('fallback')
      expect(mockGetTemplate).toHaveBeenCalledTimes(1)
      expect(mockGetServerTemplate).not.toHaveBeenCalled()
    })
  })
})
