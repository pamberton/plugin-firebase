import type { PayloadRequest } from 'payload'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getAppCheckTokenHeader, initFirebaseAppCheck } from '../app-check/client.js'
import {
  createAppCheckMiddleware,
  DEFAULT_APP_CHECK_HEADER,
  verifyAppCheckToken,
  withAppCheck,
} from '../app-check/index.js'

const mockVerifyToken = vi.fn()
const mockInitializeAppCheck = vi.fn()
const mockGetToken = vi.fn()
const mockReCaptchaV3Provider = vi.fn()
const mockReCaptchaEnterpriseProvider = vi.fn()

vi.mock('firebase-admin/app-check', () => ({
  getAppCheck: () => ({
    verifyToken: mockVerifyToken,
  }),
}))

vi.mock('firebase/app-check', () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
  initializeAppCheck: (...args: unknown[]) => mockInitializeAppCheck(...args),
  ReCaptchaEnterpriseProvider: class {
    siteKey: string
    constructor(siteKey: string) {
      this.siteKey = siteKey
      mockReCaptchaEnterpriseProvider(siteKey)
    }
  },
  ReCaptchaV3Provider: class {
    siteKey: string
    constructor(siteKey: string) {
      this.siteKey = siteKey
      mockReCaptchaV3Provider(siteKey)
    }
  },
}))

describe('Firebase App Check', () => {
  const originalEnv = { ...process.env }
  const originalWindow = globalThis.window

  beforeEach(() => {
    vi.resetAllMocks()
    process.env = { ...originalEnv }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    process.env = originalEnv
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
    delete (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN
  })

  describe('verifyAppCheckToken', () => {
    it('rejects null, undefined, or empty tokens with missing_token', async () => {
      await expect(verifyAppCheckToken(null)).resolves.toEqual({
        error: 'Missing Firebase App Check token.',
        ok: false,
        reason: 'missing_token',
      })
      await expect(verifyAppCheckToken('   ')).resolves.toEqual({
        error: 'Missing Firebase App Check token.',
        ok: false,
        reason: 'missing_token',
      })
      expect(mockVerifyToken).not.toHaveBeenCalled()
    })

    it('verifies a valid token and returns appId and decoded token', async () => {
      const decodedToken = { app_id: '1:123:web:abc', sub: '1:123:web:abc' }
      mockVerifyToken.mockResolvedValueOnce({
        alreadyConsumed: false,
        appId: '1:123:web:abc',
        token: decodedToken,
      })

      const result = await verifyAppCheckToken('valid-token')

      expect(mockVerifyToken).toHaveBeenCalledWith('valid-token', undefined)
      expect(result).toEqual({
        alreadyConsumed: false,
        appId: '1:123:web:abc',
        ok: true,
        token: decodedToken,
      })

      const customApp = { name: 'custom-app' } as never
      mockVerifyToken.mockResolvedValueOnce({ appId: '1:123:web:abc', token: decodedToken })
      await verifyAppCheckToken('valid-token', { app: customApp })
      expect(mockVerifyToken).toHaveBeenCalledTimes(2)
    })

    it('passes { consume: true } and rejects already consumed tokens', async () => {
      mockVerifyToken.mockResolvedValueOnce({
        alreadyConsumed: true,
        appId: '1:123:web:abc',
        token: {},
      })

      const result = await verifyAppCheckToken('replayed-token', { consume: true })

      expect(mockVerifyToken).toHaveBeenCalledWith('replayed-token', { consume: true })
      expect(result).toEqual({
        alreadyConsumed: true,
        appId: '1:123:web:abc',
        error: 'App Check token has already been consumed.',
        ok: false,
        reason: 'already_consumed',
      })
    })

    it('enforces allowedAppIds allowlist', async () => {
      mockVerifyToken.mockResolvedValueOnce({
        appId: '1:999:web:rogue',
        token: {},
      })

      const denied = await verifyAppCheckToken('valid-token', {
        allowedAppIds: ['1:123:web:allowed'],
      })

      expect(denied.ok).toBe(false)
      expect(denied.reason).toBe('disallowed_app_id')

      mockVerifyToken.mockResolvedValueOnce({
        appId: '1:123:web:allowed',
        token: { app_id: '1:123:web:allowed' },
      })

      const allowed = await verifyAppCheckToken('valid-token', {
        allowedAppIds: ['1:123:web:allowed'],
      })

      expect(allowed.ok).toBe(true)
      expect(allowed.appId).toBe('1:123:web:allowed')
    })

    it('returns invalid_token when verifyToken throws', async () => {
      mockVerifyToken.mockRejectedValueOnce(new Error('App Check token expired'))

      const result = await verifyAppCheckToken('expired-token')

      expect(result).toEqual({
        error: 'App Check token expired',
        ok: false,
        reason: 'invalid_token',
      })
    })

    it('allows debug bypass only in non-production when explicitly enabled and env var is true', async () => {
      vi.stubEnv('NODE_ENV', 'development')
      vi.stubEnv('FIREBASE_APPCHECK_DEBUG_BYPASS', 'true')

      await expect(verifyAppCheckToken(null, { allowDebugBypass: true })).resolves.toEqual({
        bypassed: true,
        ok: true,
      })

      // Custom env var
      vi.stubEnv('CUSTOM_BYPASS', 'true')
      await expect(
        verifyAppCheckToken(null, { allowDebugBypass: true, debugBypassEnvVar: 'CUSTOM_BYPASS' }),
      ).resolves.toEqual({
        bypassed: true,
        ok: true,
      })

      // Never bypass in production
      vi.stubEnv('NODE_ENV', 'production')
      await expect(verifyAppCheckToken(null, { allowDebugBypass: true })).resolves.toEqual({
        error: 'Missing Firebase App Check token.',
        ok: false,
        reason: 'missing_token',
      })
    })
  })

  describe('withAppCheck', () => {
    it('returns 401 JSON response when token is missing', async () => {
      const handler = vi.fn()
      const wrapped = withAppCheck(handler)
      const req = {
        context: {},
        headers: new Headers(),
      } as unknown as PayloadRequest

      const res = await wrapped(req)

      expect(res.status).toBe(401)
      await expect(res.json()).resolves.toEqual({
        error: 'Missing Firebase App Check token.',
        reason: 'missing_token',
      })
      expect(handler).not.toHaveBeenCalled()
    })

    it('attaches verification result to req.context.appCheck and calls handler on success', async () => {
      mockVerifyToken.mockResolvedValueOnce({
        appId: '1:123:web:app',
        token: { sub: '1:123:web:app' },
      })

      const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }))
      const wrapped = withAppCheck(handler, { headerName: 'X-Custom-AppCheck' })
      const req = {
        context: {},
        headers: new Headers({ 'x-custom-appcheck': 'tok-123' }),
      } as unknown as PayloadRequest

      const res = await wrapped(req)

      expect(res.status).toBe(200)
      expect(handler).toHaveBeenCalledWith(req)
      expect(req.context.appCheck).toEqual({
        alreadyConsumed: undefined,
        appId: '1:123:web:app',
        ok: true,
        token: { sub: '1:123:web:app' },
      })
    })
  })

  describe('createAppCheckMiddleware', () => {
    it('enforces App Check on matching requests and returns null when valid', async () => {
      const middleware = createAppCheckMiddleware({
        excludePaths: ['/api/health'],
        includePaths: ['/api'],
        methods: ['POST'],
      })

      // Excluded method -> skipped
      await expect(
        middleware(new Request('https://example.com/api/posts', { method: 'GET' })),
      ).resolves.toBeNull()

      // Excluded path -> skipped
      await expect(
        middleware(new Request('https://example.com/api/health', { method: 'POST' })),
      ).resolves.toBeNull()

      // Non-included path -> skipped
      await expect(
        middleware(new Request('https://example.com/public', { method: 'POST' })),
      ).resolves.toBeNull()

      // Included path missing token -> 401
      const denied = await middleware(
        new Request('https://example.com/api/posts', { method: 'POST' }),
      )
      expect(denied?.status).toBe(401)

      // Included path valid token -> null
      mockVerifyToken.mockResolvedValueOnce({ appId: 'app-1', token: {} })
      const allowed = await middleware(
        new Request('https://example.com/api/posts', {
          headers: { [DEFAULT_APP_CHECK_HEADER]: 'valid-tok' },
          method: 'POST',
        }),
      )
      expect(allowed).toBeNull()
    })
  })

  describe('browser client helpers', () => {
    it('returns null on SSR when window is undefined and {} from getAppCheckTokenHeader', async () => {
      delete (globalThis as { window?: unknown }).window

      expect(initFirebaseAppCheck({ siteKey: 'site-key-123' })).toBeNull()
      await expect(getAppCheckTokenHeader()).resolves.toEqual({})
    })

    it('initializes ReCaptchaEnterpriseProvider, sets debug token, caches instance, and returns header', async () => {
      vi.resetModules()
      ;(globalThis as { window?: unknown }).window = globalThis

      const clientModule = await import('../app-check/client.js')
      const fakeInstance = { app: {} }
      mockInitializeAppCheck.mockReturnValueOnce(fakeInstance)
      mockGetToken.mockResolvedValueOnce({ token: 'app-check-jwt' })

      const instance1 = clientModule.initFirebaseAppCheck({
        debugToken: 'debug-secret',
        provider: 'recaptcha-enterprise',
        siteKey: 'enterprise-key',
      })
      const instance2 = clientModule.initFirebaseAppCheck({
        siteKey: 'ignored-second-call',
      })

      expect(
        (globalThis as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string })
          .FIREBASE_APPCHECK_DEBUG_TOKEN,
      ).toBe('debug-secret')
      expect(mockReCaptchaEnterpriseProvider).toHaveBeenCalledWith('enterprise-key')
      expect(mockInitializeAppCheck).toHaveBeenCalledTimes(1)
      expect(instance1).toBe(fakeInstance)
      expect(instance2).toBe(fakeInstance)

      const headers = await clientModule.getAppCheckTokenHeader(undefined, true)
      expect(mockGetToken).toHaveBeenCalledWith(fakeInstance, true)
      expect(headers).toEqual({ 'X-Firebase-AppCheck': 'app-check-jwt' })

      mockGetToken.mockResolvedValueOnce({ token: 'custom-jwt' })
      const customHeaders = await clientModule.getAppCheckTokenHeader(
        undefined,
        false,
        'X-Custom-AppCheck',
      )
      expect(customHeaders).toEqual({ 'X-Custom-AppCheck': 'custom-jwt' })

      // Gracefully returns {} if getToken throws
      mockGetToken.mockRejectedValueOnce(new Error('attestation failed'))
      await expect(clientModule.getAppCheckTokenHeader()).resolves.toEqual({})
    })
  })
})
