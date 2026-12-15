import type { PayloadRequest } from 'payload'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createCustomClaimsSyncHook,
  createCustomClaimsValidationHook,
  MAX_CUSTOM_CLAIMS_BYTES,
  RESERVED_FIREBASE_CLAIMS,
  validateCustomClaims,
} from '../auth/customClaims.js'
import * as syncWithFirebaseExports from '../collections/Users/hooks/syncWithFirebase.js'

const mockGetUser = vi.fn()
const mockRevokeRefreshTokens = vi.fn()
const mockSetCustomUserClaims = vi.fn()

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: mockGetUser,
    revokeRefreshTokens: mockRevokeRefreshTokens,
    setCustomUserClaims: mockSetCustomUserClaims,
  }),
}))

describe('Custom Claims RBAC (customClaims)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  describe('exports & constants', () => {
    it('exports expected limits and reserved claims, and re-exports from syncWithFirebase', () => {
      expect(MAX_CUSTOM_CLAIMS_BYTES).toBe(1000)
      expect(RESERVED_FIREBASE_CLAIMS).toContain('firebase')
      expect(RESERVED_FIREBASE_CLAIMS).toContain('email')
      expect(RESERVED_FIREBASE_CLAIMS).toContain('sub')

      expect(syncWithFirebaseExports.MAX_CUSTOM_CLAIMS_BYTES).toBe(MAX_CUSTOM_CLAIMS_BYTES)
      expect(syncWithFirebaseExports.RESERVED_FIREBASE_CLAIMS).toBe(RESERVED_FIREBASE_CLAIMS)
      expect(syncWithFirebaseExports.validateCustomClaims).toBe(validateCustomClaims)
      expect(syncWithFirebaseExports.createCustomClaimsSyncHook).toBe(createCustomClaimsSyncHook)
    })
  })

  describe('validateCustomClaims', () => {
    it('accepts valid claims and returns compact JSON byte length', () => {
      const claims = { role: 'admin', roles: ['editor', 'publisher'] }
      const result = validateCustomClaims(claims)

      expect(result.claims).toBe(claims)
      expect(result.byteLength).toBe(Buffer.byteLength(JSON.stringify(claims), 'utf8'))
    })

    it.each(['iss', 'sub', 'aud', 'firebase', 'email', 'email_verified', 'user_id'])(
      'throws an Error when reserved Firebase claim "%s" is present',
      (reservedKey) => {
        expect(() => validateCustomClaims({ [reservedKey]: 'value', role: 'admin' })).toThrow(
          new RegExp(reservedKey),
        )
      },
    )

    it('accepts claims right at the 1000-byte limit', () => {
      const prefix = '{"a":"'
      const suffix = '"}'
      const paddingLength = MAX_CUSTOM_CLAIMS_BYTES - prefix.length - suffix.length
      const claims = { a: 'x'.repeat(paddingLength) }

      const result = validateCustomClaims(claims)
      expect(result.byteLength).toBe(1000)
    })

    it('throws a descriptive Error with actual byte length and 1000-byte limit when exceeding 1000 bytes', () => {
      // Multi-byte UTF-8 characters ensure byte length (not string length) is enforced
      const claims = { note: '€'.repeat(350) }
      const expectedBytes = Buffer.byteLength(JSON.stringify(claims), 'utf8')

      expect(expectedBytes).toBeGreaterThan(1000)
      expect(() => validateCustomClaims(claims)).toThrow(
        new RegExp(`${expectedBytes}.*1000`),
      )
    })
  })

  describe('createCustomClaimsSyncHook', () => {
    const createReq = (overrides?: Partial<PayloadRequest>): PayloadRequest =>
      ({
        context: {},
        payload: {
          logger: {
            warn: vi.fn(),
          },
        },
        ...overrides,
      }) as unknown as PayloadRequest

    it('skips when skipFirebaseSync is set on context or req.context', async () => {
      const hook = createCustomClaimsSyncHook()
      const doc = { id: '1', firebaseUID: 'uid-1', role: 'admin' }

      await hook({
        collection: {} as never,
        context: { skipFirebaseSync: true },
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq(),
      })

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq({ context: { skipFirebaseSync: true } }),
      })

      expect(mockSetCustomUserClaims).not.toHaveBeenCalled()
    })

    it('skips when doc has no firebaseUID', async () => {
      const hook = createCustomClaimsSyncHook()
      const doc = { id: '1', role: 'admin' }

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).not.toHaveBeenCalled()
    })

    it('extracts default claimFields (role, roles) on create and calls setCustomUserClaims', async () => {
      mockSetCustomUserClaims.mockResolvedValueOnce(undefined)
      const hook = createCustomClaimsSyncHook()
      const doc = {
        id: '1',
        email: 'user@example.com',
        firebaseUID: 'uid-1',
        role: 'admin',
        roles: ['admin', 'editor'],
      }

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).toHaveBeenCalledTimes(1)
      expect(mockSetCustomUserClaims).toHaveBeenCalledWith('uid-1', {
        role: 'admin',
        roles: ['admin', 'editor'],
      })
    })

    it('supports custom claimFields and async getClaims', async () => {
      mockSetCustomUserClaims.mockResolvedValueOnce(undefined)
      const hook = createCustomClaimsSyncHook({
        getClaims: ({ doc }) =>
          Promise.resolve({
            orgId: doc.orgId,
            tier: 'pro',
          }),
      })

      const doc = { id: '1', firebaseUID: 'uid-2', orgId: 'org-42' }
      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).toHaveBeenCalledWith('uid-2', {
        orgId: 'org-42',
        tier: 'pro',
      })
    })

    it('skips setCustomUserClaims on update when claims are deep-equal to previousDoc', async () => {
      const hook = createCustomClaimsSyncHook({
        getClaims: ({ doc }) => doc.permissions as Record<string, unknown>,
      })

      const doc = {
        id: '1',
        firebaseUID: 'uid-3',
        permissions: Object.fromEntries([
          ['b', 2],
          ['a', [1, 2]],
        ]),
      }

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'update',
        previousDoc: {
          id: '1',
          firebaseUID: 'uid-3',
          permissions: { a: [1, 2], b: 2 },
        },
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).not.toHaveBeenCalled()
    })

    it('merges with existing Firebase claims and deletes null keys when preserveExistingClaims is true', async () => {
      mockGetUser.mockResolvedValueOnce({
        customClaims: { legacyFlag: true, role: 'viewer', tier: 'free' },
      })
      mockSetCustomUserClaims.mockResolvedValueOnce(undefined)

      const hook = createCustomClaimsSyncHook({
        claimFields: ['role', 'legacyFlag'],
        preserveExistingClaims: true,
      })

      const doc = {
        id: '1',
        firebaseUID: 'uid-4',
        legacyFlag: null,
        role: 'editor',
      }

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'update',
        previousDoc: {
          id: '1',
          firebaseUID: 'uid-4',
          role: 'viewer',
        },
        req: createReq(),
      })

      expect(mockGetUser).toHaveBeenCalledWith('uid-4')
      expect(mockSetCustomUserClaims).toHaveBeenCalledWith('uid-4', {
        role: 'editor',
        tier: 'free',
      })
    })

    it('throws on overflow when onOverflow is throw (default)', async () => {
      const hook = createCustomClaimsSyncHook({
        claimFields: ['bigField'],
      })

      const doc = { id: '1', bigField: 'a'.repeat(1100), firebaseUID: 'uid-5' }

      await expect(
        hook({
          collection: {} as never,
          context: {},
          data: doc,
          doc,
          operation: 'create',
          previousDoc: undefined as never,
          req: createReq(),
        }),
      ).rejects.toThrow(/1000/)

      expect(mockSetCustomUserClaims).not.toHaveBeenCalled()
    })

    it('logs warning and skips setCustomUserClaims when onOverflow is warn', async () => {
      const hook = createCustomClaimsSyncHook({
        claimFields: ['bigField'],
        onOverflow: 'warn',
      })
      const req = createReq()
      const doc = { id: '1', bigField: 'a'.repeat(1100), firebaseUID: 'uid-6' }

      await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req,
      })

      expect(mockSetCustomUserClaims).not.toHaveBeenCalled()
      expect(req.payload.logger.warn).toHaveBeenCalledWith(expect.stringContaining('1000'))
    })

    it('always throws on reserved Firebase claims even when onOverflow is warn', async () => {
      const hook = createCustomClaimsSyncHook({
        claimFields: ['email'],
        onOverflow: 'warn',
      })
      const doc = { id: '1', email: 'a@b.com', firebaseUID: 'uid-7' }

      await expect(
        hook({
          collection: {} as never,
          context: {},
          data: doc,
          doc,
          operation: 'create',
          previousDoc: undefined as never,
          req: createReq(),
        }),
      ).rejects.toThrow(/reserved/i)
    })

    it('revokes refresh tokens when revokeTokensOnChange is true or predicate returns true', async () => {
      mockSetCustomUserClaims.mockResolvedValue(undefined)
      mockRevokeRefreshTokens.mockResolvedValue(undefined)

      const hookTrue = createCustomClaimsSyncHook({
        revokeTokensOnChange: true,
      })
      const doc1 = { id: '1', firebaseUID: 'uid-8', role: 'admin' }

      await hookTrue({
        collection: {} as never,
        context: {},
        data: doc1,
        doc: doc1,
        operation: 'create',
        previousDoc: undefined as never,
        req: createReq(),
      })

      expect(mockRevokeRefreshTokens).toHaveBeenCalledWith('uid-8')

      vi.clearAllMocks()
      mockSetCustomUserClaims.mockResolvedValue(undefined)

      const predicate = vi.fn().mockReturnValue(false)
      const hookFn = createCustomClaimsSyncHook({
        revokeTokensOnChange: predicate,
      })
      const doc2 = { id: '1', firebaseUID: 'uid-9', role: 'editor' }

      await hookFn({
        collection: {} as never,
        context: {},
        data: doc2,
        doc: doc2,
        operation: 'update',
        previousDoc: { id: '1', firebaseUID: 'uid-9', role: 'viewer' },
        req: createReq(),
      })

      expect(predicate).toHaveBeenCalledWith({
        claims: { role: 'editor' },
        doc: { id: '1', firebaseUID: 'uid-9', role: 'editor' },
        previousClaims: { role: 'viewer' },
        previousDoc: { id: '1', firebaseUID: 'uid-9', role: 'viewer' },
      })
      expect(mockRevokeRefreshTokens).not.toHaveBeenCalled()
    })

    it('logs Firebase Admin failures via req.payload.logger.warn without throwing', async () => {
      mockSetCustomUserClaims.mockRejectedValueOnce(new Error('Firebase unavailable'))
      const hook = createCustomClaimsSyncHook()
      const req = createReq()
      const doc = { id: '1', firebaseUID: 'uid-10', role: 'admin' }

      const result = await hook({
        collection: {} as never,
        context: {},
        data: doc,
        doc,
        operation: 'create',
        previousDoc: undefined as never,
        req,
      })

      expect(result).toEqual({ id: '1', firebaseUID: 'uid-10', role: 'admin' })
      expect(req.payload.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Firebase unavailable'),
      )
    })

    it('syncs claims when firebaseUID is linked during update and strips null fields when !preserveExistingClaims', async () => {
      mockSetCustomUserClaims.mockResolvedValue(undefined)
      const hook = createCustomClaimsSyncHook({
        claimFields: ['role', 'tier'],
      })

      // Update that links firebaseUID without changing role must still push claims
      await hook({
        collection: {} as never,
        context: {},
        data: { firebaseUID: 'newly-linked-uid', role: 'editor' },
        doc: { id: '1', firebaseUID: 'newly-linked-uid', role: 'editor' },
        operation: 'update',
        previousDoc: { id: '1', firebaseUID: null, role: 'editor' },
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).toHaveBeenCalledWith('newly-linked-uid', { role: 'editor' })

      // Clearing a claim field to null omits it instead of writing { tier: null }
      await hook({
        collection: {} as never,
        context: {},
        data: { role: 'editor', tier: null },
        doc: { id: '1', firebaseUID: 'newly-linked-uid', role: 'editor', tier: null },
        operation: 'update',
        previousDoc: { id: '1', firebaseUID: 'newly-linked-uid', role: 'editor', tier: 'pro' },
        req: createReq(),
      })

      expect(mockSetCustomUserClaims).toHaveBeenLastCalledWith('newly-linked-uid', {
        role: 'editor',
      })
    })
  })

  describe('createCustomClaimsValidationHook (beforeChange)', () => {
    it('rejects overflowing claims before DB commit (including getClaims and create) when onOverflow is throw', async () => {
      const hook = createCustomClaimsValidationHook({
        claimFields: ['bigField'],
      })

      await expect(
        hook({
          collection: {} as never,
          context: {},
          data: { bigField: 'x'.repeat(1050) },
          operation: 'update',
          originalDoc: { id: '1', firebaseUID: 'uid-1' },
          req: { context: {} } as PayloadRequest,
        }),
      ).rejects.toThrow(/1000/)

      // Runs on create even before firebaseUID is populated, and evaluates getClaims
      const getClaimsHook = createCustomClaimsValidationHook({
        getClaims: ({ doc }) => ({ payloadBlob: doc.blob }),
      })
      await expect(
        getClaimsHook({
          collection: {} as never,
          context: {},
          data: { blob: 'y'.repeat(1050) },
          operation: 'create',
          originalDoc: undefined as never,
          req: { context: {} } as PayloadRequest,
        }),
      ).rejects.toThrow(/1000/)

      const warnHook = createCustomClaimsValidationHook({
        claimFields: ['bigField'],
        onOverflow: 'warn',
      })
      await expect(
        warnHook({
          collection: {} as never,
          context: {},
          data: { bigField: 'x'.repeat(1050) },
          operation: 'update',
          originalDoc: { id: '1', firebaseUID: 'uid-1' },
          req: { context: {} } as PayloadRequest,
        }),
      ).resolves.toEqual({ bigField: 'x'.repeat(1050) })
    })
  })
})
