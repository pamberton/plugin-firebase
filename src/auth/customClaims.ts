/* eslint-disable no-console */
import type {
  CollectionAfterChangeHook,
  CollectionBeforeChangeHook,
  PayloadRequest,
} from 'payload'

import { getAuth } from 'firebase-admin/auth'

import type { FirebaseUserData } from '../collections/Users/hooks/syncWithFirebase.js'

import '../lib/firebase-admin.js'

/**
 * Maximum serialized byte length allowed by Firebase Auth for a user's custom claims.
 */
export const MAX_CUSTOM_CLAIMS_BYTES = 1000

/**
 * Firebase Auth JWT claim keys that are reserved by Firebase/OIDC and cannot be used as custom claims.
 */
export const RESERVED_FIREBASE_CLAIMS = [
  'iss',
  'sub',
  'aud',
  'exp',
  'iat',
  'auth_time',
  'nonce',
  'acr',
  'amr',
  'azp',
  'firebase',
  'email',
  'email_verified',
  'phone_number',
  'name',
  'picture',
  'user_id',
] as const

const RESERVED_CLAIMS_SET = new Set<string>(RESERVED_FIREBASE_CLAIMS)

/**
 * Options for {@link createCustomClaimsSyncHook}.
 */
export interface CustomClaimsSyncOptions {
  /**
   * Document fields to extract as custom claims when `getClaims` is not provided.
   * Defaults to `['role', 'roles']`.
   */
  claimFields?: string[]
  /**
   * Custom extractor function that computes the Firebase custom claims for a user document.
   */
  getClaims?: (args: {
    doc: FirebaseUserData
    operation: 'create' | 'update'
    previousDoc?: FirebaseUserData
    req: PayloadRequest
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
  /**
   * Behavior when serialized custom claims exceed {@link MAX_CUSTOM_CLAIMS_BYTES}.
   * Defaults to `'throw'`.
   */
  onOverflow?: 'throw' | 'warn'
  /**
   * When `true`, fetches existing Firebase Auth custom claims via `getAuth().getUser(uid)` and
   * merges them underneath the new claims. Setting a claim key to `null` deletes it.
   * Defaults to `false`.
   */
  preserveExistingClaims?: boolean
  /**
   * When `true` (or returning `true`), revokes the user's Firebase refresh tokens whenever
   * custom claims are written so clients refresh their ID tokens promptly instead of waiting
   * up to 1 hour.
   * Defaults to `false`.
   */
  revokeTokensOnChange?:
    | ((args: {
        claims: Record<string, unknown>
        doc: FirebaseUserData
        previousClaims?: Record<string, unknown>
        previousDoc?: FirebaseUserData
      }) => boolean)
    | boolean
}

class CustomClaimsOverflowError extends Error {
  byteLength: number

  constructor(byteLength: number) {
    super(
      `Custom claims payload (${byteLength} bytes) exceeds the ${MAX_CUSTOM_CLAIMS_BYTES}-byte Firebase Auth limit.`,
    )
    this.name = 'CustomClaimsOverflowError'
    this.byteLength = byteLength
  }
}

const formatErrorDetail = (err: unknown): string => {
  if (err instanceof Error) {
    return err.message
  }
  if (typeof err === 'string') {
    return err
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string') {
      return message
    }
  }
  try {
    return JSON.stringify(err) ?? 'Unknown error'
  } catch {
    return 'Unknown error'
  }
}

const logWarn = (req: PayloadRequest | undefined, message: string, err?: unknown): void => {
  const detail = err !== undefined ? `: ${formatErrorDetail(err)}` : ''
  const formatted = `[@pamberton/plugin-firebase] ${message}${detail}`
  if (req?.payload?.logger?.warn) {
    req.payload.logger.warn(formatted)
  } else {
    console.warn(formatted)
  }
}

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) {
    return true
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) {
        return false
      }
    }
    return true
  }

  const aObj = a as Record<string, unknown>
  const bObj = b as Record<string, unknown>
  const aKeys = Object.keys(aObj).filter((key) => aObj[key] !== undefined)
  const bKeys = Object.keys(bObj).filter((key) => bObj[key] !== undefined)

  if (aKeys.length !== bKeys.length) {
    return false
  }

  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bObj, key) || bObj[key] === undefined) {
      return false
    }
    if (!deepEqual(aObj[key], bObj[key])) {
      return false
    }
  }

  return true
}

const pickClaimFields = (
  doc: FirebaseUserData,
  claimFields: string[],
): Record<string, unknown> => {
  const extracted: Record<string, unknown> = {}
  for (const field of claimFields) {
    if (doc[field] !== undefined) {
      extracted[field] = doc[field]
    }
  }
  return extracted
}

const stripNullishClaims = (claims: Record<string, unknown>): Record<string, unknown> => {
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(claims)) {
    if (value !== null && value !== undefined) {
      cleaned[key] = value
    }
  }
  return cleaned
}

/**
 * Validates custom claims against Firebase Auth reserved claim names and the 1000-byte payload limit.
 *
 * @throws {Error} When a reserved Firebase claim key is present or the serialized payload exceeds 1000 bytes.
 */
export function validateCustomClaims(claims: Record<string, unknown>): {
  byteLength: number
  claims: Record<string, unknown>
} {
  for (const key of Object.keys(claims)) {
    if (RESERVED_CLAIMS_SET.has(key)) {
      throw new Error(
        `Custom claims cannot contain reserved Firebase Auth claim key "${key}".`,
      )
    }
  }

  const serialized = JSON.stringify(claims) ?? '{}'
  const byteLength = Buffer.byteLength(serialized, 'utf8')

  if (byteLength > MAX_CUSTOM_CLAIMS_BYTES) {
    throw new CustomClaimsOverflowError(byteLength)
  }

  return { byteLength, claims }
}

/**
 * Creates a Payload `beforeChange` collection hook that validates custom claim payload size
 * (1000-byte limit) and reserved Firebase Auth claim keys BEFORE the database write commits.
 * When `onOverflow === 'warn'`, size overflows are skipped cleanly so `afterChange` can log them.
 */
export function createCustomClaimsValidationHook(
  options: CustomClaimsSyncOptions = {},
): CollectionBeforeChangeHook<FirebaseUserData> {
  const {
    claimFields = ['role', 'roles'],
    getClaims,
    onOverflow = 'throw',
    preserveExistingClaims = false,
  } = options

  return async ({ context, data, operation, originalDoc, req }) => {
    if (context?.skipFirebaseSync || req?.context?.skipFirebaseSync) {
      return data
    }

    const candidateDoc = {
      ...(originalDoc || {}),
      ...(data || {}),
    } as FirebaseUserData

    const rawClaims = getClaims
      ? ((await getClaims({
          doc: candidateDoc,
          operation,
          previousDoc: originalDoc,
          req,
        })) ?? {})
      : pickClaimFields(candidateDoc, claimFields)

    const extractedClaims = preserveExistingClaims ? rawClaims : stripNullishClaims(rawClaims)

    try {
      validateCustomClaims(extractedClaims)
    } catch (err: unknown) {
      if (err instanceof CustomClaimsOverflowError && onOverflow === 'warn') {
        return data
      }
      throw err instanceof Error ? err : new Error(String(err))
    }

    return data
  }
}

/**
 * Creates a Payload `afterChange` collection hook that synchronizes RBAC or custom claims
 * from a user document into Firebase Auth custom user claims.
 */
export function createCustomClaimsSyncHook(
  options: CustomClaimsSyncOptions = {},
): CollectionAfterChangeHook<FirebaseUserData> {
  const {
    claimFields = ['role', 'roles'],
    getClaims,
    onOverflow = 'throw',
    preserveExistingClaims = false,
    revokeTokensOnChange = false,
  } = options

  return async ({ context, doc, operation, previousDoc, req }) => {
    if (context?.skipFirebaseSync || req?.context?.skipFirebaseSync || !doc?.firebaseUID) {
      return doc
    }

    const uid = doc.firebaseUID
    const extractFromDoc = async (
      targetDoc: FirebaseUserData,
      targetPrevDoc?: FirebaseUserData,
    ): Promise<Record<string, unknown>> => {
      if (getClaims) {
        return (
          (await getClaims({
            doc: targetDoc,
            operation,
            previousDoc: targetPrevDoc,
            req,
          })) ?? {}
        )
      }
      return pickClaimFields(targetDoc, claimFields)
    }

    const extractedClaims = await extractFromDoc(doc, previousDoc)
    const normalizedClaims = preserveExistingClaims
      ? extractedClaims
      : stripNullishClaims(extractedClaims)

    let previousClaims: Record<string, unknown> | undefined
    const uidJustLinked =
      operation === 'update' &&
      Boolean(previousDoc) &&
      previousDoc.firebaseUID !== doc.firebaseUID

    if (operation === 'update' && previousDoc && !preserveExistingClaims && !uidJustLinked) {
      const rawPrevClaims = await extractFromDoc(previousDoc, undefined)
      previousClaims = stripNullishClaims(rawPrevClaims)
      if (deepEqual(normalizedClaims, previousClaims)) {
        return doc
      }
    }

    let finalClaims: Record<string, unknown> = { ...normalizedClaims }
    let existingClaims: Record<string, unknown> | undefined

    if (preserveExistingClaims) {
      try {
        const userRecord = await getAuth().getUser(uid)
        existingClaims = (userRecord.customClaims ?? {}) as Record<string, unknown>
      } catch (err: unknown) {
        logWarn(req, `Could not fetch existing custom claims for Firebase user ${uid}`, err)
        return doc
      }

      const merged: Record<string, unknown> = { ...existingClaims }
      for (const [key, value] of Object.entries(extractedClaims)) {
        if (value === null || value === undefined) {
          delete merged[key]
        } else {
          merged[key] = value
        }
      }
      finalClaims = merged

      if (!uidJustLinked && deepEqual(finalClaims, existingClaims)) {
        return doc
      }
    }

    try {
      validateCustomClaims(finalClaims)
    } catch (err: unknown) {
      if (err instanceof CustomClaimsOverflowError && onOverflow === 'warn') {
        logWarn(req, err.message)
        return doc
      }
      throw err
    }

    try {
      await getAuth().setCustomUserClaims(uid, finalClaims)

      const shouldRevoke =
        typeof revokeTokensOnChange === 'function'
          ? revokeTokensOnChange({
              claims: finalClaims,
              doc,
              previousClaims: preserveExistingClaims ? existingClaims : previousClaims,
              previousDoc,
            })
          : Boolean(revokeTokensOnChange)

      if (shouldRevoke) {
        await getAuth().revokeRefreshTokens(uid)
      }
    } catch (err: unknown) {
      logWarn(req, 'Could not sync custom claims to Firebase Auth', err)
    }

    return doc
  }
}
