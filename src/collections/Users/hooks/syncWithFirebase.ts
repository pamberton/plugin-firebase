import type {
  CollectionAfterDeleteHook,
  CollectionBeforeChangeHook,
  PayloadRequest,
  TypeWithID,
} from 'payload'

import { getAuth } from 'firebase-admin/auth'

import '../../../lib/firebase-admin.js'

export interface FirebaseUserData extends TypeWithID {
  [key: string]: unknown
  email?: string
  firebaseUID?: null | string
  name?: null | string
  password?: string
}

const logWarn = (req: PayloadRequest | undefined, message: string, err: unknown): void => {
  const detail = (err as { message?: string })?.message || String(err)
  const formatted = `[@pamberton/plugin-firebase] ${message}: ${detail}`
  if (req?.payload?.logger?.warn) {
    req.payload.logger.warn(formatted)
  } else {
    // eslint-disable-next-line no-console
    console.warn(formatted)
  }
}

export const beforeUserChange: CollectionBeforeChangeHook<FirebaseUserData> = async ({
  context,
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (context?.skipFirebaseSync || req?.context?.skipFirebaseSync) {
    return data
  }

  const normalizedEmail =
    typeof data.email === 'string' ? data.email.toLowerCase().trim() : undefined

  if (operation === 'create') {
    if (!data.firebaseUID && normalizedEmail) {
      try {
        const existingUser = await getAuth().getUserByEmail(normalizedEmail)
        data.firebaseUID = existingUser.uid
      } catch (err: unknown) {
        const error = err as { code?: string; message?: string }
        if (
          error.code === 'auth/user-not-found' ||
          error.code === 'auth/user-not-found/user-not-found' ||
          error.code?.includes('user-not-found')
        ) {
          const createParams: { displayName?: string; email: string; password?: string } = {
            email: normalizedEmail,
          }
          if (data.password && data.password.length >= 6) {
            createParams.password = data.password
          }
          if (data.name) {
            createParams.displayName = data.name
          }
          try {
            const newFirebaseUser = await getAuth().createUser(createParams)
            data.firebaseUID = newFirebaseUser.uid
          } catch (createErr: unknown) {
            logWarn(req, 'Could not create user in Firebase Auth', createErr)
          }
        } else {
          logWarn(req, 'Could not check user in Firebase Auth', err)
        }
      }
    }
  } else if (operation === 'update') {
    if (
      originalDoc?.firebaseUID &&
      data.firebaseUID !== undefined &&
      data.firebaseUID !== originalDoc.firebaseUID
    ) {
      data.firebaseUID = originalDoc.firebaseUID
    }
    const uid = originalDoc?.firebaseUID || data.firebaseUID
    if (uid) {
      const updateParams: { displayName?: null | string; email?: string; password?: string } = {}
      if (normalizedEmail && normalizedEmail !== originalDoc?.email?.toLowerCase().trim()) {
        updateParams.email = normalizedEmail
      }
      if (data.password && data.password.length >= 6) {
        updateParams.password = data.password
      }
      if (data.name !== undefined && data.name !== originalDoc?.name) {
        updateParams.displayName = data.name === '' ? null : data.name
      }
      if (Object.keys(updateParams).length > 0) {
        try {
          await getAuth().updateUser(uid, updateParams)
        } catch (err: unknown) {
          logWarn(req, 'Could not update user in Firebase Auth', err)
        }
      }
    }
  }

  return data
}

export const afterUserDelete: CollectionAfterDeleteHook<FirebaseUserData> = async ({
  context,
  doc,
  req,
}) => {
  if (context?.skipFirebaseSync || req?.context?.skipFirebaseSync) {
    return doc
  }

  if (doc?.firebaseUID) {
    try {
      await getAuth().deleteUser(doc.firebaseUID)
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string }
      if (error.code !== 'auth/user-not-found' && !error.code?.includes('user-not-found')) {
        logWarn(req, 'Could not delete user in Firebase Auth', err)
      }
    }
  }

  return doc
}

export {
  createCustomClaimsSyncHook,
  createCustomClaimsValidationHook,
  type CustomClaimsSyncOptions,
  MAX_CUSTOM_CLAIMS_BYTES,
  RESERVED_FIREBASE_CLAIMS,
  validateCustomClaims,
} from '../../../auth/customClaims.js'
