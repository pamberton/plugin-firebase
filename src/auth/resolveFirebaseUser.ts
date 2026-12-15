import type { Payload, PayloadRequest } from 'payload'

import { randomBytes } from 'crypto'
import { fieldAffectsData, flattenTopLevelFields } from 'payload/shared'

export interface DecodedFirebaseToken {
  email?: string
  email_verified?: boolean
  name?: string
  uid: string
}

export interface ResolveFirebaseUserOptions {
  allowSSOSignup: boolean
  decodedToken: DecodedFirebaseToken
  payload: Payload
  req?: PayloadRequest
  requireEmailVerified: boolean
  usersCollectionSlug: string
}

export type ResolvedFirebaseUserResult =
  | {
      reason: 'email_unverified' | 'sso_disabled' | 'uid_mismatch' | 'user_locked'
      status: 'denied'
      user: null
    }
  | {
      status: 'authenticated'
      user: { [key: string]: unknown; email: string; id: number | string }
    }

export const isUserLocked = (lockUntil: unknown): boolean => {
  if (!lockUntil) {
    return false
  }
  if (lockUntil instanceof Date) {
    return !Number.isNaN(lockUntil.getTime()) && lockUntil > new Date()
  }
  if (typeof lockUntil === 'string' || typeof lockUntil === 'number') {
    const lockDate = new Date(lockUntil)
    return !Number.isNaN(lockDate.getTime()) && lockDate > new Date()
  }
  return false
}

/**
 * Shared helper that resolves an existing Payload user by `firebaseUID` or verified `email`,
 * or provisions a new user when `allowSSOSignup` is enabled.
 */
export const resolveFirebaseUser = async ({
  allowSSOSignup,
  decodedToken,
  payload,
  req,
  requireEmailVerified,
  usersCollectionSlug,
}: ResolveFirebaseUserOptions): Promise<ResolvedFirebaseUserResult> => {
  const collectionConfig = payload.collections?.[usersCollectionSlug]?.config
  const authDepth =
    typeof collectionConfig?.auth === 'object' && typeof collectionConfig.auth.depth === 'number'
      ? collectionConfig.auth.depth
      : undefined

  // 1. Search by firebaseUID
  const { docs: usersByUid } = await payload.find({
    collection: usersCollectionSlug,
    ...(authDepth !== undefined ? { depth: authDepth } : {}),
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    where: {
      firebaseUID: {
        equals: decodedToken.uid,
      },
    },
  })

  if (usersByUid?.[0]) {
    const foundUser = usersByUid[0] as unknown as {
      [key: string]: unknown
      email: string
      id: number | string
      lockUntil?: unknown
    }
    if (isUserLocked(foundUser.lockUntil)) {
      return {
        reason: 'user_locked',
        status: 'denied',
        user: null,
      }
    }
    return {
      status: 'authenticated',
      user: foundUser,
    }
  }

  const normalizedEmail =
    typeof decodedToken.email === 'string' ? decodedToken.email.toLowerCase().trim() : undefined

  const isEmailVerified =
    !requireEmailVerified || Boolean(normalizedEmail && decodedToken.email_verified === true)

  if (!isEmailVerified) {
    return {
      reason: 'email_unverified',
      status: 'denied',
      user: null,
    }
  }

  // 2. Fallback search by verified email
  if (normalizedEmail) {
    const { docs: usersByEmail } = await payload.find({
      collection: usersCollectionSlug,
      ...(authDepth !== undefined ? { depth: authDepth } : {}),
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      where: {
        email: {
          equals: normalizedEmail,
        },
      },
    })

    if (usersByEmail?.[0]) {
      const matchedUser = usersByEmail[0] as unknown as {
        [key: string]: unknown
        email: string
        firebaseUID?: null | string
        id: number | string
        lockUntil?: unknown
      }

      if (matchedUser.firebaseUID && matchedUser.firebaseUID !== decodedToken.uid) {
        return {
          reason: 'uid_mismatch',
          status: 'denied',
          user: null,
        }
      }

      if (isUserLocked(matchedUser.lockUntil)) {
        return {
          reason: 'user_locked',
          status: 'denied',
          user: null,
        }
      }

      const updatedUser = await payload.update({
        id: matchedUser.id,
        collection: usersCollectionSlug,
        context: { skipFirebaseSync: true },
        data: {
          firebaseUID: decodedToken.uid,
        },
        ...(authDepth !== undefined ? { depth: authDepth } : {}),
        overrideAccess: true,
        req,
      })

      return {
        status: 'authenticated',
        user: updatedUser as unknown as {
          [key: string]: unknown
          email: string
          id: number | string
        },
      }
    }
  }

  // 3. Create new user if not found (only if allowSSOSignup is true)
  if (!allowSSOSignup) {
    return {
      reason: 'sso_disabled',
      status: 'denied',
      user: null,
    }
  }

  const email = normalizedEmail || `${decodedToken.uid}@firebase.user`
  const randomPassword = randomBytes(24).toString('base64url')

  const collectionFields = collectionConfig?.fields
  const hasNameField =
    !Array.isArray(collectionFields) ||
    flattenTopLevelFields(collectionFields).some(
      (field) => fieldAffectsData(field) && field.name === 'name',
    )

  const createData: Record<string, unknown> = {
    email,
    firebaseUID: decodedToken.uid,
    password: randomPassword,
  }

  if (hasNameField) {
    createData.name = decodedToken.name || email.split('@')[0]
  }

  const newUser = await payload.create({
    collection: usersCollectionSlug,
    context: { skipFirebaseSync: true },
    data: createData,
    ...(authDepth !== undefined ? { depth: authDepth } : {}),
    overrideAccess: true,
    req,
  })

  return {
    status: 'authenticated',
    user: newUser as unknown as { [key: string]: unknown; email: string; id: number | string },
  }
}
