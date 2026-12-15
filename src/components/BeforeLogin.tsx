'use client'

import type { AuthProvider } from 'firebase/auth'

import {
  getRedirectResult,
  GithubAuthProvider,
  OAuthProvider,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth'
import React, { useCallback, useEffect, useState } from 'react'

import { getAppCheckTokenHeader, initFirebaseAppCheck } from '../app-check/client.js'
import { auth, googleProvider } from '../lib/firebase-client.js'

export type SSOProvider = 'apple' | 'github' | 'google' | 'microsoft'

export interface BeforeLoginProps {
  adminRoute?: string
  apiRoute?: string
  appCheckDebugToken?: boolean | string
  appCheckHeaderName?: string
  appCheckProvider?: 'recaptcha-enterprise' | 'recaptcha-v3'
  appCheckSiteKey?: string
  authMode?: 'popup' | 'redirect'
  providers?: SSOProvider[]
  usersCollectionSlug?: string
}

const PROVIDER_LABELS: Record<SSOProvider, string> = {
  apple: 'Apple',
  github: 'GitHub',
  google: 'Google',
  microsoft: 'Microsoft',
}

const createAuthProvider = (provider: SSOProvider): AuthProvider => {
  switch (provider) {
    case 'apple':
      return new OAuthProvider('apple.com')
    case 'github':
      return new GithubAuthProvider()
    case 'google':
      return googleProvider
    case 'microsoft':
      return new OAuthProvider('microsoft.com')
  }
}

const resolveSafeRedirect = (adminRoute?: string): string => {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const redirectParam = params.get('redirect')
    if (redirectParam && redirectParam.startsWith('/') && !redirectParam.startsWith('//')) {
      return redirectParam
    }
    if (adminRoute) {
      return adminRoute
    }
    const derivedAdminPath = window.location.pathname.replace(/\/login\/?$/, '')
    if (derivedAdminPath && derivedAdminPath.startsWith('/')) {
      return derivedAdminPath
    }
  }
  return adminRoute || '/admin'
}

const renderProviderIcon = (provider: SSOProvider): React.ReactNode => {
  switch (provider) {
    case 'apple':
      return (
        <svg fill="currentColor" height="18" viewBox="0 0 24 24" width="18">
          <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
        </svg>
      )
    case 'github':
      return (
        <svg fill="currentColor" height="18" viewBox="0 0 24 24" width="18">
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
      )
    case 'google':
      return (
        <svg height="18" viewBox="0 0 24 24" width="18">
          <path
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            fill="#4285F4"
          />
          <path
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            fill="#34A853"
          />
          <path
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
            fill="#FBBC05"
          />
          <path
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
            fill="#EA4335"
          />
        </svg>
      )
    case 'microsoft':
      return (
        <svg height="18" viewBox="0 0 24 24" width="18">
          <path d="M1 1h10v10H1z" fill="#F25022" />
          <path d="M13 1h10v10H13z" fill="#7FBA00" />
          <path d="M1 13h10v10H1z" fill="#00A4EF" />
          <path d="M13 13h10v10H13z" fill="#FFB900" />
        </svg>
      )
  }
}

const renderSpinner = (): React.ReactNode => (
  <svg fill="none" style={{ height: '18px', width: '18px' }} viewBox="0 0 24 24">
    <animateTransform
      attributeName="transform"
      dur="1s"
      from="0 12 12"
      repeatCount="indefinite"
      to="360 12 12"
      type="rotate"
    />
    <circle
      cx="12"
      cy="12"
      r="10"
      stroke="currentColor"
      strokeWidth="4"
      style={{ opacity: 0.25 }}
    />
    <path
      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
      fill="currentColor"
      style={{ opacity: 0.75 }}
    />
  </svg>
)

const VALID_PROVIDERS = new Set<SSOProvider>(['apple', 'github', 'google', 'microsoft'])

const parseEnvProviders = (raw: string | undefined): SSOProvider[] => {
  if (!raw) {
    return ['google']
  }
  const parsed = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p): p is SSOProvider => VALID_PROVIDERS.has(p as SSOProvider))
  return parsed.length ? parsed : ['google']
}

const resolveEnvAuthMode = (raw: string | undefined): 'popup' | 'redirect' =>
  raw === 'redirect' ? 'redirect' : 'popup'

const resolveEnvAppCheckDebugToken = (raw: string | undefined): boolean | string | undefined => {
  if (raw === undefined || raw === '') {
    return undefined
  }
  if (raw === 'true') {
    return true
  }
  if (raw === 'false') {
    return false
  }
  return raw
}

export const BeforeLogin: React.FC<BeforeLoginProps> = ({
  adminRoute,
  apiRoute,
  appCheckDebugToken,
  appCheckHeaderName,
  appCheckProvider,
  appCheckSiteKey,
  authMode,
  providers,
  usersCollectionSlug,
}) => {
  const resolvedAuthMode =
    authMode ?? resolveEnvAuthMode(process.env.NEXT_PUBLIC_FIREBASE_AUTH_MODE)
  const resolvedProviders =
    providers !== undefined
      ? providers
      : parseEnvProviders(process.env.NEXT_PUBLIC_FIREBASE_SSO_PROVIDERS)
  const resolvedDebugToken =
    appCheckDebugToken ??
    resolveEnvAppCheckDebugToken(process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN)
  const resolvedAppCheckProvider =
    appCheckProvider ??
    (process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_PROVIDER === 'recaptcha-enterprise'
      ? 'recaptcha-enterprise'
      : process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_PROVIDER === 'recaptcha-v3'
        ? 'recaptcha-v3'
        : undefined)

  const [loadingProvider, setLoadingProvider] = useState<null | SSOProvider>(null)
  const [error, setError] = useState<null | string>(null)

  const loading = loadingProvider !== null
  const activeProviders: SSOProvider[] = resolvedProviders.length ? resolvedProviders : ['google']
  const defaultProvider = activeProviders[0] || 'google'

  useEffect(() => {
    const resolvedSiteKey = appCheckSiteKey || process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY
    if (resolvedSiteKey) {
      initFirebaseAppCheck({
        debugToken: resolvedDebugToken,
        provider: resolvedAppCheckProvider,
        siteKey: resolvedSiteKey,
      })
    }
  }, [appCheckSiteKey, resolvedAppCheckProvider, resolvedDebugToken])

  const exchangeIdTokenAndRedirect = useCallback(
    async (idToken: string) => {
      const targetUserSlug =
        usersCollectionSlug ||
        process.env.NEXT_PUBLIC_FIREBASE_USERS_COLLECTION_SLUG ||
        process.env.FIREBASE_USERS_COLLECTION_SLUG ||
        'users'
      const endpoint = apiRoute || `/api/${targetUserSlug}/firebase-login`
      const appCheckHeaders = await getAppCheckTokenHeader(undefined, false, appCheckHeaderName)
      const res = await fetch(endpoint, {
        body: JSON.stringify({ idToken }),
        headers: {
          'Content-Type': 'application/json',
          ...appCheckHeaders,
        },
        method: 'POST',
      })

      const data = await res.json()

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to authenticate with Payload CMS')
      }

      window.location.href = resolveSafeRedirect(adminRoute)
    },
    [adminRoute, apiRoute, appCheckHeaderName, usersCollectionSlug],
  )

  useEffect(() => {
    if (resolvedAuthMode !== 'redirect') {
      return
    }

    let cancelled = false

    const completeRedirectSignIn = async () => {
      try {
        const result = await getRedirectResult(auth)
        if (!result || cancelled) {
          return
        }
        setLoadingProvider(defaultProvider)
        setError(null)
        const idToken = await result.user.getIdToken()
        if (!cancelled) {
          await exchangeIdTokenAndRedirect(idToken)
        }
      } catch (err: unknown) {
        if (cancelled) {
          return
        }
        const errorObj = err as { message?: string }
        // eslint-disable-next-line no-console
        console.error('SSO redirect sign-in error:', err)
        setError(errorObj?.message || 'SSO redirect sign-in failed. Please try again.')
        setLoadingProvider(null)
      }
    }

    void completeRedirectSignIn()

    return () => {
      cancelled = true
    }
  }, [defaultProvider, exchangeIdTokenAndRedirect, resolvedAuthMode])

  const handleProviderSignIn = async (provider: SSOProvider) => {
    setLoadingProvider(provider)
    setError(null)
    const label = PROVIDER_LABELS[provider]

    try {
      const authProvider = createAuthProvider(provider)

      if (resolvedAuthMode === 'redirect') {
        await signInWithRedirect(auth, authProvider)
        return
      }

      // 1. Authenticate with provider via Firebase Auth Client SDK
      const result = await signInWithPopup(auth, authProvider)
      const idToken = await result.user.getIdToken()

      // 2. Authenticate with Payload API to set payload-token cookie & redirect
      await exchangeIdTokenAndRedirect(idToken)
    } catch (err: unknown) {
      const errorObj = err as { message?: string }
      // eslint-disable-next-line no-console
      console.error(`${label} SSO Sign-in error:`, err)
      setError(errorObj?.message || `${label} SSO sign-in failed. Please try again.`)
      setLoadingProvider(null)
    }
  }

  return (
    <div style={{ marginBottom: '24px' }}>
      <div
        style={{
          alignItems: 'center',
          backgroundColor: 'var(--theme-elevation-50, #f8f9fa)',
          border: '1px solid var(--theme-elevation-150, #e9ecef)',
          borderRadius: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          padding: '16px 20px',
        }}
      >
        <p
          style={{
            color: 'var(--theme-elevation-800, #333)',
            fontSize: '14px',
            fontWeight: 500,
            margin: 0,
          }}
        >
          Sign in with single sign-on:
        </p>

        {activeProviders.map((provider) => {
          const label = PROVIDER_LABELS[provider]
          const isProviderLoading = loadingProvider === provider
          return (
            <button
              disabled={loading}
              key={provider}
              onBlur={(e) => {
                if (!loading) {
                  e.currentTarget.style.backgroundColor = 'var(--theme-elevation-0, #ffffff)'
                  e.currentTarget.style.boxShadow = '0 1px 2px rgba(0,0,0,0.05)'
                }
              }}
              onClick={() => handleProviderSignIn(provider)}
              onFocus={(e) => {
                if (!loading) {
                  e.currentTarget.style.backgroundColor = 'var(--theme-elevation-100, #f8f9fa)'
                  e.currentTarget.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)'
                }
              }}
              onMouseOut={(e) => {
                if (!loading) {
                  e.currentTarget.style.backgroundColor = 'var(--theme-elevation-0, #ffffff)'
                  e.currentTarget.style.boxShadow = '0 1px 2px rgba(0,0,0,0.05)'
                }
              }}
              onMouseOver={(e) => {
                if (!loading) {
                  e.currentTarget.style.backgroundColor = 'var(--theme-elevation-100, #f8f9fa)'
                  e.currentTarget.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)'
                }
              }}
              style={{
                alignItems: 'center',
                backgroundColor: 'var(--theme-elevation-0, #ffffff)',
                border: '1px solid var(--theme-elevation-200, #dadce0)',
                borderRadius: '6px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                color: 'var(--theme-elevation-800, #3c4043)',
                cursor: loading ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                fontSize: '14px',
                fontWeight: 600,
                gap: '10px',
                justifyContent: 'center',
                opacity: loading ? 0.7 : 1,
                padding: '10px 16px',
                transition: 'background-color 0.2s, box-shadow 0.2s',
                width: '100%',
              }}
              type="button"
            >
              {isProviderLoading ? renderSpinner() : renderProviderIcon(provider)}
              <span>
                {isProviderLoading ? `Signing in with ${label}...` : `Sign in with ${label}`}
              </span>
            </button>
          )
        })}

        {error && (
          <p
            style={{
              color: 'var(--theme-error-500, #dc3545)',
              fontSize: '13px',
              margin: '4px 0 0 0',
              textAlign: 'center',
            }}
          >
            {error}
          </p>
        )}
      </div>

      <div
        style={{
          alignItems: 'center',
          display: 'flex',
          gap: '12px',
          margin: '16px 0',
        }}
      >
        <div
          style={{
            backgroundColor: 'var(--theme-elevation-150, #e9ecef)',
            flex: 1,
            height: '1px',
          }}
        />
        <span
          style={{
            color: 'var(--theme-elevation-500, #6c757d)',
            fontSize: '12px',
            textTransform: 'uppercase',
          }}
        >
          or with email
        </span>
        <div
          style={{
            backgroundColor: 'var(--theme-elevation-150, #e9ecef)',
            flex: 1,
            height: '1px',
          }}
        />
      </div>
    </div>
  )
}

export default BeforeLogin
