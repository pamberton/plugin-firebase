import type { Config } from 'payload'

import { type CloudSchedulerAccessOptions, createCloudSchedulerAccessHandler } from './oidcAccess.js'

export interface FirebaseJobsOptions {
  /**
   * Disables in-process `jobs.autoRun` cron timers (which are unsuitable on serverless/Cloud Run).
   * Defaults to `true` when `isServerlessRuntime()` is true, and `false` otherwise.
   */
  disableAutoRun?: boolean
  /**
   * Optional logger used to warn when `autoRun` is automatically disabled on serverless runtimes.
   */
  logger?: { warn: (message: string) => void }
  /**
   * Controls whether `access.run` replaces an existing `jobsConfig.access?.run` handler.
   * Set to `true` to override an existing handler, or `false` to never attach one.
   */
  overrideAccess?: boolean
  /**
   * Options passed to `createCloudSchedulerAccessHandler`.
   */
  schedulerAccess?: CloudSchedulerAccessOptions
}

/**
 * Returns `true` when running inside a serverless Google Cloud or Firebase runtime
 * (Cloud Run, Cloud Functions, Cloud Run Jobs, or Firebase App Hosting).
 */
export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.FUNCTION_TARGET ||
      process.env.FIREBASE_APP_HOSTING ||
      process.env.CLOUD_RUN_JOB,
  )
}

/**
 * Wraps Payload's `jobs` configuration for Firebase App Hosting / Cloud Run:
 * - Attaches OIDC-verified `access.run` for Cloud Scheduler (`/api/payload-jobs/run`).
 * - Disables in-process `autoRun` on serverless runtimes to prevent lost or duplicate cron ticks.
 */
export function withFirebaseJobs(
  jobsConfig: NonNullable<Config['jobs']> = {},
  options: FirebaseJobsOptions = {},
): NonNullable<Config['jobs']> {
  const serverless = isServerlessRuntime()
  const shouldDisableAutoRun =
    options.disableAutoRun === true || (serverless && options.disableAutoRun !== false)

  if (shouldDisableAutoRun && jobsConfig.autoRun !== undefined) {
    const message =
      '[@pamberton/plugin-firebase] In-process jobs.autoRun was disabled because a serverless runtime was detected. Trigger /api/payload-jobs/run via Google Cloud Scheduler instead.'
    if (options.logger) {
      options.logger.warn(message)
    } else {
      // eslint-disable-next-line no-console
      console.warn(message)
    }
  }

  const shouldAttachAccess =
    options.overrideAccess === true ||
    (!jobsConfig.access?.run && options.overrideAccess !== false)

  if (shouldAttachAccess) {
    const schedulerAccess = options.schedulerAccess
    const hasAuthConstraint =
      Boolean(schedulerAccess?.audience) ||
      Boolean(schedulerAccess?.allowedServiceAccounts?.length) ||
      schedulerAccess?.allowAnyVerifiedGoogleAccount === true ||
      schedulerAccess?.allowStaticSecretFallback === true ||
      Boolean(schedulerAccess?.fallbackSecretEnvVar)

    if (!hasAuthConstraint) {
      const warnMsg =
        '[@pamberton/plugin-firebase] withFirebaseJobs attached fail-closed Cloud Scheduler access without schedulerAccess.audience, allowedServiceAccounts, or static secret fallback. OIDC bearer tokens will be rejected until configured.'
      if (options.logger) {
        options.logger.warn(warnMsg)
      } else {
        // eslint-disable-next-line no-console
        console.warn(warnMsg)
      }
    }
  }

  const access: NonNullable<Config['jobs']>['access'] = {
    ...jobsConfig.access,
    ...(shouldAttachAccess
      ? { run: createCloudSchedulerAccessHandler(options.schedulerAccess) }
      : {}),
  }

  const nextJobsConfig: NonNullable<Config['jobs']> = {
    ...jobsConfig,
    access,
  }

  if (shouldDisableAutoRun) {
    nextJobsConfig.autoRun = undefined
  }

  return nextJobsConfig
}
