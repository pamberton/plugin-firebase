import type { AppCheck, CustomProvider } from 'firebase/app-check'

import {
  getToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
} from 'firebase/app-check'

import { firebaseApp } from '../lib/firebase-client.js'

/**
 * Options for initializing Firebase App Check in the browser.
 */
export interface InitAppCheckOptions {
  /**
   * Custom App Check provider instance. Overrides `provider` and `siteKey` when supplied.
   */
  customProvider?: CustomProvider | ReCaptchaEnterpriseProvider | ReCaptchaV3Provider
  /**
   * Sets `self.FIREBASE_APPCHECK_DEBUG_TOKEN` in the browser for local development.
   */
  debugToken?: boolean | string
  /**
   * Enables automatic background refresh of App Check tokens.
   * Defaults to `true`.
   */
  isTokenAutoRefreshEnabled?: boolean
  /**
   * Built-in reCAPTCHA provider type to use when `customProvider` is omitted.
   * Defaults to `'recaptcha-v3'`.
   */
  provider?: 'recaptcha-enterprise' | 'recaptcha-v3'
  /**
   * reCAPTCHA site key required when using `'recaptcha-v3'` or `'recaptcha-enterprise'`.
   */
  siteKey?: string
}

let cachedAppCheck: AppCheck | null = null

/**
 * Initializes and caches the browser Firebase App Check singleton.
 * Returns `null` during SSR (`typeof window === 'undefined'`) or if neither `customProvider`
 * nor `siteKey` is provided.
 */
export function initFirebaseAppCheck(options: InitAppCheckOptions = {}): AppCheck | null {
  if (cachedAppCheck) {
    return cachedAppCheck
  }

  if (typeof window === 'undefined') {
    return null
  }

  if (options.debugToken !== undefined) {
    const globalScope = (typeof self !== 'undefined' ? self : window) as unknown as {
      FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string
    }
    globalScope.FIREBASE_APPCHECK_DEBUG_TOKEN = options.debugToken
  }

  let selectedProvider = options.customProvider

  if (!selectedProvider) {
    if (!options.siteKey) {
      return null
    }
    selectedProvider =
      options.provider === 'recaptcha-enterprise'
        ? new ReCaptchaEnterpriseProvider(options.siteKey)
        : new ReCaptchaV3Provider(options.siteKey)
  }

  cachedAppCheck = initializeAppCheck(firebaseApp, {
    isTokenAutoRefreshEnabled: options.isTokenAutoRefreshEnabled ?? true,
    provider: selectedProvider,
  })

  return cachedAppCheck
}

/**
 * Retrieves an App Check token and formats it as `{ [headerName]: token }`.
 * Returns `{}` if App Check has not been initialized or token retrieval fails.
 */
export async function getAppCheckTokenHeader(
  appCheckInstance?: AppCheck,
  forceRefresh = false,
  headerName = 'X-Firebase-AppCheck',
): Promise<Record<string, string>> {
  const instance = appCheckInstance ?? cachedAppCheck
  if (!instance) {
    return {}
  }

  try {
    const result = await getToken(instance, forceRefresh)
    if (!result?.token) {
      return {}
    }
    return {
      [headerName]: result.token,
    }
  } catch {
    return {}
  }
}
