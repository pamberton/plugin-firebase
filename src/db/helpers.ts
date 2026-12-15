export type DatabasePhase = 'BUILD' | 'LOCAL_DEV' | 'RUNTIME'

/**
 * Checks if a live remote database connection string is supplied in the environment.
 * Returns true if DATABASE_URL_OIDC, DATABASE_URL_BUILD, or a non-localhost DATABASE_URL/URI is present.
 */
export function hasLiveDatabaseConfig(): boolean {
  if (
    process.env.DATABASE_URL_OIDC ||
    process.env.DATABASE_URI_OIDC ||
    process.env.DATABASE_URL_BUILD
  ) {
    return true
  }
  const url = process.env.DATABASE_URL || process.env.DATABASE_URI
  if (!url) {
    return false
  }
  return !url.includes('127.0.0.1') && !url.includes('localhost') && !url.includes('::1')
}

/**
 * Determines whether the current environment is local development (i.e. no live remote DB string set).
 */
export function isDevEnvironment(): boolean {
  return !hasLiveDatabaseConfig()
}

/**
 * Identifies the active database configuration phase:
 * - 'RUNTIME': process.env.DATABASE_URL_OIDC (or DATABASE_URI_OIDC) is set (Cloud Run runtime)
 * - 'BUILD': Remote non-localhost URL (e.g. SCRAM) is active (Cloud Build or external DB)
 * - 'LOCAL_DEV': Localhost or fallback in-memory emulator
 */
export function getDatabasePhase(): DatabasePhase {
  if (process.env.DATABASE_URL_OIDC || process.env.DATABASE_URI_OIDC) {
    return 'RUNTIME'
  }
  if (process.env.DATABASE_URL_BUILD) {
    return 'BUILD'
  }
  const url = process.env.DATABASE_URL || process.env.DATABASE_URI
  if (url && !url.includes('127.0.0.1') && !url.includes('localhost') && !url.includes('::1')) {
    return 'BUILD'
  }
  return 'LOCAL_DEV'
}

/**
 * Resolves the database connection URL for Payload CMS.
 *
 * Precedence Order:
 * 1. DATABASE_URL_OIDC / DATABASE_URI_OIDC: Runtime GCP IAM keyless OIDC auth (overrides at runtime)
 * 2. DATABASE_URL / DATABASE_URI: Standard Payload DB env var (SCRAM during Cloud Build or local dev)
 * 3. DATABASE_URL_BUILD: Fallback for legacy Cloud Build configs
 * 4. defaultUrl: Default local emulator URL ('mongodb://127.0.0.1:27017/payload')
 */
export function getDatabaseUrl(defaultUrl: string = 'mongodb://127.0.0.1:27017/payload'): string {
  return (
    process.env.DATABASE_URL_OIDC ||
    process.env.DATABASE_URI_OIDC ||
    process.env.DATABASE_URL ||
    process.env.DATABASE_URI ||
    process.env.DATABASE_URL_BUILD ||
    defaultUrl
  )
}
