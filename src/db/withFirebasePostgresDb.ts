import type { PostgresAdapterArgs } from '@payloadcms/db-postgres'

import { postgresAdapter } from '@payloadcms/db-postgres'

import { getDatabasePhase, getDatabaseUrl } from './helpers.js'

const DEFAULT_POSTGRES_URL = 'postgresql://127.0.0.1:5432/payload'

export interface SqlConnectIsolationOptions {
  /**
   * Explicit opt-in to allow Drizzle `push: true` against the same schema managed by SQL Connect.
   * Defaults to `false`.
   */
  allowConflictingPush?: boolean
  /**
   * Enables the SQL Connect DDL isolation guard when Firebase SQL Connect (`schema.gql`)
   * manages DDL on the same Cloud SQL PostgreSQL database.
   */
  enabled: boolean
  /**
   * PostgreSQL schema managed by Firebase SQL Connect. Defaults to `'public'`.
   */
  schema?: string
}

export type FirebasePostgresDbOptions = {
  /**
   * Cloud SQL instance connection name (e.g. `project:region:instance`).
   * Defaults to `process.env.CLOUD_SQL_CONNECTION_NAME`.
   */
  cloudSqlConnectionName?: string
  /**
   * Fallback PostgreSQL connection URL when no environment variables are set.
   * Defaults to `'postgresql://127.0.0.1:5432/payload'`.
   */
  defaultUrl?: string
  /**
   * Optional `pg` Pool configuration merged on top of serverless-safe defaults.
   */
  pool?: PostgresAdapterArgs['pool']
  /**
   * Guard configuration to prevent Drizzle DDL push from colliding with Firebase SQL Connect (`schema.gql`).
   */
  sqlConnect?: SqlConnectIsolationOptions
  /**
   * Explicit PostgreSQL connection URL override.
   */
  url?: string
} & Omit<PostgresAdapterArgs, 'pool'>

const isExplicitRemoteTcpHost = (url: string | undefined): boolean => {
  if (!url) {
    return false
  }
  try {
    const parsed = new URL(url)
    return (
      Boolean(parsed.hostname) &&
      parsed.hostname !== '127.0.0.1' &&
      parsed.hostname !== 'localhost' &&
      parsed.hostname !== '::1'
    )
  } catch {
    return false
  }
}

const parsePostgresConnectionString = (
  connectionString: string,
): {
  application_name?: string
  database?: string
  password?: string
  port?: number
  queryHost?: string
  ssl?: { rejectUnauthorized: boolean } | boolean
  user?: string
} => {
  try {
    // Node's WHATWG URL rejects empty-host Unix socket URLs like
    // `postgresql://user:pass@/mydb?host=/cloudsql/proj:region:inst`.
    const normalizedForUrl = connectionString.replace(
      /^(postgres(?:ql)?:\/\/(?:[^/?#@]*@)?)\/(.*)$/i,
      '$1localhost/$2',
    )
    const parsed = new URL(normalizedForUrl)
    const database = parsed.pathname.replace(/^\/+/, '')
    const port = parsed.port ? Number(parsed.port) : undefined
    const rawHostParam = parsed.searchParams.get('host')
    const queryHost = rawHostParam && rawHostParam.startsWith('/') ? rawHostParam : undefined
    const applicationName = parsed.searchParams.get('application_name') || undefined
    const sslmode = parsed.searchParams.get('sslmode')?.toLowerCase()

    let ssl: { rejectUnauthorized: boolean } | boolean | undefined
    if (sslmode === 'disable') {
      ssl = false
    } else if (sslmode === 'require' || sslmode === 'prefer' || sslmode === 'allow') {
      ssl = { rejectUnauthorized: false }
    } else if (sslmode === 'verify-ca' || sslmode === 'verify-full') {
      ssl = { rejectUnauthorized: true }
    }

    return {
      ...(applicationName ? { application_name: applicationName } : {}),
      ...(database ? { database: decodeURIComponent(database) } : {}),
      ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
      ...(port && Number.isFinite(port) ? { port } : {}),
      ...(queryHost ? { queryHost } : {}),
      ...(ssl !== undefined ? { ssl } : {}),
      ...(parsed.username ? { user: decodeURIComponent(parsed.username) } : {}),
    }
  } catch {
    return {}
  }
}

/**
 * Resolves a serverless-safe `pg.Pool` configuration for Cloud SQL for PostgreSQL,
 * Cloud Run, and Firebase App Hosting, including Unix socket support via
 * `CLOUD_SQL_CONNECTION_NAME`.
 */
export function getPostgresConnectionConfig(
  options: FirebasePostgresDbOptions = {},
): PostgresAdapterArgs['pool'] {
  const connectionString =
    (typeof options.url === 'string' && options.url.length > 0 ? options.url : undefined) ||
    options.pool?.connectionString ||
    getDatabaseUrl(options.defaultUrl || DEFAULT_POSTGRES_URL)

  const parsedParams = parsePostgresConnectionString(connectionString)
  const { queryHost, ...parsedPoolParams } = parsedParams

  const explicitCloudSql = options.cloudSqlConnectionName
  const cloudSqlConnectionName = explicitCloudSql || process.env.CLOUD_SQL_CONNECTION_NAME

  const hasExplicitTcpOverride =
    Boolean(options.pool?.host) ||
    Boolean(options.pool?.connectionString && !explicitCloudSql) ||
    (!explicitCloudSql &&
      (isExplicitRemoteTcpHost(options.url) || isExplicitRemoteTcpHost(connectionString)))

  const cloudSqlHost =
    cloudSqlConnectionName && !hasExplicitTcpOverride
      ? cloudSqlConnectionName.startsWith('/cloudsql/')
        ? cloudSqlConnectionName
        : `/cloudsql/${cloudSqlConnectionName}`
      : undefined

  const resolvedHost = options.pool?.host ?? cloudSqlHost ?? queryHost
  const shouldDropConnectionString =
    Boolean(resolvedHost) &&
    (!options.pool?.connectionString || Boolean(explicitCloudSql) || Boolean(options.pool?.host))

  // In node-postgres (`pg`), `connectionString` overrides `host` during Client initialization.
  // When targeting a Cloud SQL Unix socket (or explicit `pool.host`),
  // extract credentials/database/query options from the URL and omit `connectionString` so `host` takes effect.
  if (resolvedHost && shouldDropConnectionString) {
    const { connectionString: _ignoredPoolConnStr, ...restPoolOptions } = options.pool ?? {}
    return {
      ...parsedPoolParams,
      connectionTimeoutMillis: 10_000,
      host: resolvedHost,
      idleTimeoutMillis: 30_000,
      max: 5,
      ...restPoolOptions,
    }
  }

  return {
    connectionString,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    max: 5,
    ...options.pool,
  }
}

/**
 * Wraps `@payloadcms/db-postgres` (`postgresAdapter`) with Cloud SQL Unix socket resolution,
 * serverless-safe pool defaults, production/runtime `push: false` safety, and a DDL isolation
 * guard for Firebase SQL Connect (`schema.gql`).
 */
export function withFirebasePostgresDb(adapterOptions: FirebasePostgresDbOptions = {}) {
  const {
    cloudSqlConnectionName: _cloudSqlConnectionName,
    defaultUrl: _defaultUrl,
    pool: _pool,
    push: requestedPush,
    sqlConnect,
    url: _url,
    ...restAdapterOptions
  } = adapterOptions

  let resolvedPush = requestedPush

  if (sqlConnect?.enabled) {
    const drizzleSchema = adapterOptions.schemaName || 'public'
    const sqlConnectSchema = sqlConnect.schema || 'public'

    if (
      requestedPush === true &&
      drizzleSchema === sqlConnectSchema &&
      !sqlConnect.allowConflictingPush
    ) {
      throw new Error(
        `Drizzle push: true cannot target PostgreSQL schema "${drizzleSchema}" while Firebase SQL Connect (schema.gql) manages DDL for schema "${sqlConnectSchema}". ` +
          'Isolate Payload tables into a dedicated schemaName, disable push (push: false) and use explicit migrations, or set sqlConnect.allowConflictingPush: true.',
      )
    }

    if (sqlConnect.allowConflictingPush === true) {
      resolvedPush = requestedPush
    } else if (drizzleSchema === sqlConnectSchema || requestedPush === undefined) {
      resolvedPush = false
    }
  } else if (
    resolvedPush === undefined &&
    (getDatabasePhase() === 'RUNTIME' || process.env.NODE_ENV === 'production')
  ) {
    resolvedPush = false
  }

  return postgresAdapter({
    ...restAdapterOptions,
    pool: getPostgresConnectionConfig(adapterOptions),
    ...(resolvedPush !== undefined ? { push: resolvedPush } : {}),
  })
}
