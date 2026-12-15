import type { PayloadRequest } from 'payload'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  afterUserDelete,
  beforeUserChange,
  type FirebaseUserData,
} from '../collections/Users/hooks/syncWithFirebase.js'

const mockCreateUser = vi.fn()
const mockDeleteUser = vi.fn()
const mockGetUserByEmail = vi.fn()
const mockUpdateUser = vi.fn()

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    createUser: mockCreateUser,
    deleteUser: mockDeleteUser,
    getUserByEmail: mockGetUserByEmail,
    updateUser: mockUpdateUser,
  }),
}))

describe('User Synchronization Hooks (syncWithFirebase)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  describe('beforeUserChange', () => {
    it('skips Firebase sync when req.context.skipFirebaseSync is true', async () => {
      const data: Partial<FirebaseUserData> = { email: 'skip@example.com' }
      const req = { context: { skipFirebaseSync: true } } as unknown as PayloadRequest

      const result = await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'create',
        req,
      })

      expect(result).toBe(data)
      expect(mockGetUserByEmail).not.toHaveBeenCalled()
      expect(mockCreateUser).not.toHaveBeenCalled()
    })

    it('links existing Firebase user UID on create when email exists in Firebase', async () => {
      mockGetUserByEmail.mockResolvedValueOnce({ uid: 'existing-fb-uid-1' })

      const data: Partial<FirebaseUserData> = { email: 'existing@example.com' }
      const req = { context: {} } as unknown as PayloadRequest

      const result = await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'create',
        req,
      })

      expect(mockGetUserByEmail).toHaveBeenCalledWith('existing@example.com')
      expect(mockCreateUser).not.toHaveBeenCalled()
      expect(result.firebaseUID).toBe('existing-fb-uid-1')
    })

    it('creates a new Firebase user on create when getUserByEmail throws auth/user-not-found', async () => {
      const notFoundErr = new Error('User not found') as { code: string } & Error
      notFoundErr.code = 'auth/user-not-found'
      mockGetUserByEmail.mockRejectedValueOnce(notFoundErr)
      mockCreateUser.mockResolvedValueOnce({ uid: 'newly-created-fb-uid' })

      const data: Partial<FirebaseUserData> = {
        name: 'Jane Doe',
        email: 'jane@example.com',
        password: 'securePassword123',
      }
      const req = { context: {} } as unknown as PayloadRequest

      const result = await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'create',
        req,
      })

      expect(mockCreateUser).toHaveBeenCalledWith({
        displayName: 'Jane Doe',
        email: 'jane@example.com',
        password: 'securePassword123',
      })
      expect(result.firebaseUID).toBe('newly-created-fb-uid')
    })

    it('updates email, password, and displayName in Firebase Auth on update operation', async () => {
      mockUpdateUser.mockResolvedValueOnce({})

      const originalDoc: FirebaseUserData = {
        id: 'user-1',
        name: 'Old Name',
        email: 'old@example.com',
        firebaseUID: 'fb-uid-100',
      }
      const data: Partial<FirebaseUserData> = {
        name: 'New Name',
        email: 'new@example.com',
        password: 'newPassword123',
      }
      const req = { context: {} } as unknown as PayloadRequest

      await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'update',
        originalDoc,
        req,
      })

      expect(mockUpdateUser).toHaveBeenCalledWith('fb-uid-100', {
        displayName: 'New Name',
        email: 'new@example.com',
        password: 'newPassword123',
      })
    })

    it('prevents overwriting an existing firebaseUID during update operation', async () => {
      const originalDoc: FirebaseUserData = {
        id: 'user-1',
        email: 'user@example.com',
        firebaseUID: 'legit-fb-uid',
      }
      const data: Partial<FirebaseUserData> = {
        email: 'user@example.com',
        firebaseUID: 'spoofed-fb-uid',
      }
      const req = { context: {} } as unknown as PayloadRequest

      const result = await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'update',
        originalDoc,
        req,
      })

      expect(result.firebaseUID).toBe('legit-fb-uid')
    })

    it('logs warnings via req.payload.logger.warn when Firebase update fails', async () => {
      mockUpdateUser.mockRejectedValueOnce(new Error('Firebase network error'))
      const warnSpy = vi.fn()

      const originalDoc: FirebaseUserData = {
        id: 'user-1',
        email: 'old@example.com',
        firebaseUID: 'fb-uid-100',
      }
      const data: Partial<FirebaseUserData> = {
        email: 'updated@example.com',
      }
      const req = {
        context: {},
        payload: { logger: { warn: warnSpy } },
      } as unknown as PayloadRequest

      await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'update',
        originalDoc,
        req,
      })

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Could not update user in Firebase Auth: Firebase network error'),
      )
    })

    it('clears displayName in Firebase Auth when name is set to null or empty string on update', async () => {
      mockUpdateUser.mockResolvedValueOnce({})

      const originalDoc: FirebaseUserData = {
        id: 'user-1',
        name: 'Existing Name',
        email: 'user@example.com',
        firebaseUID: 'fb-uid-100',
      }
      const data: Partial<FirebaseUserData> = {
        name: null,
        email: 'user@example.com',
      }
      const req = { context: {} } as unknown as PayloadRequest

      await beforeUserChange({
        collection: {} as never,
        context: req.context,
        data,
        operation: 'update',
        originalDoc,
        req,
      })

      expect(mockUpdateUser).toHaveBeenCalledWith('fb-uid-100', {
        displayName: null,
      })
    })
  })

  describe('afterUserDelete', () => {
    it('deletes user from Firebase Auth when doc has firebaseUID', async () => {
      mockDeleteUser.mockResolvedValueOnce({})
      const doc: FirebaseUserData = {
        id: 'user-1',
        email: 'deleted@example.com',
        firebaseUID: 'fb-uid-delete-1',
      }
      const req = { context: {} } as unknown as PayloadRequest

      await afterUserDelete({
        id: 'user-1',
        collection: {} as never,
        context: req.context,
        doc,
        req,
      })

      expect(mockDeleteUser).toHaveBeenCalledWith('fb-uid-delete-1')
    })

    it('skips deletion when req.context.skipFirebaseSync is true', async () => {
      const doc: FirebaseUserData = {
        id: 'user-1',
        firebaseUID: 'fb-uid-delete-1',
      }
      const req = { context: { skipFirebaseSync: true } } as unknown as PayloadRequest

      await afterUserDelete({
        id: 'user-1',
        collection: {} as never,
        context: req.context,
        doc,
        req,
      })

      expect(mockDeleteUser).not.toHaveBeenCalled()
    })
  })
})
