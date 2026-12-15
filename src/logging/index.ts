import type { PayloadRequest } from 'payload'

import { createGcpLoggingPinoConfig } from '@google-cloud/pino-logging-gcp-config'
import { timingSafeEqual } from 'crypto'
import pino, { type Logger, type LoggerOptions } from 'pino'

export interface GcpLoggerOptions {
  level?: string
  pinoOptions?: LoggerOptions
  service?: string
  version?: string
}

/**
 * Creates a Pino logger configured for Google Cloud Logging (Stackdriver).
 * Automatically formats log messages with GCP severity levels and service context
 * for seamless ingestion in Google Cloud Run and Firebase App Hosting.
 */
export function createGcpLogger(options: GcpLoggerOptions = {}): Logger {
  const service = options.service || process.env.SERVICE_NAME || process.env.K_SERVICE || 'payload'
  const level = options.level || process.env.LOG_LEVEL || 'info'
  const version = options.version || process.env.K_REVISION || process.env.npm_package_version

  return pino(
    createGcpLoggingPinoConfig(
      {
        serviceContext: {
          service,
          ...(version ? { version } : {}),
        },
      },
      {
        level,
        ...options.pinoOptions,
      },
    ),
  )
}

export interface CronAccessOptions {
  /**
   * If true, authenticated users are also allowed to trigger the job. Defaults to true.
   */
  allowUser?: boolean
  /**
   * The environment variable name holding the shared secret. Defaults to 'CRON_SECRET'.
   */
  secretEnvVar?: string
}

/**
 * Creates an access control handler for Payload background jobs triggered by Google Cloud Scheduler
 * or Firebase App Hosting cron endpoints using HTTP Bearer token authentication.
 */
export function createCronAccessHandler(options: CronAccessOptions = {}) {
  const secretEnvVar = options.secretEnvVar || 'CRON_SECRET'
  const allowUser = options.allowUser ?? true

  return ({
    req,
  }: {
    req?: { headers?: Headers | Record<string, unknown>; user?: unknown } | PayloadRequest
  }): boolean => {
    if (allowUser && req?.user) {
      return true
    }

    const secret = process.env[secretEnvVar]
    if (!secret) {
      return false
    }

    const headers = req?.headers as
      | { authorization?: string; Authorization?: string; get?: (name: string) => null | string }
      | undefined
    const authHeader =
      (typeof headers?.get === 'function' ? headers.get('authorization') : null) ||
      headers?.authorization ||
      headers?.Authorization

    if (typeof authHeader !== 'string') {
      return false
    }

    const expected = Buffer.from(`Bearer ${secret}`)
    const actual = Buffer.from(authHeader)
    if (expected.byteLength !== actual.byteLength) {
      return false
    }

    return timingSafeEqual(expected, actual)
  }
}
