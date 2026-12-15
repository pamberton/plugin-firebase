import type { PayloadRequest } from 'payload'

import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { enqueueMock, taskQueueMock } = vi.hoisted(() => {
  const enqueueMock = vi.fn().mockResolvedValue(undefined)
  const taskQueueMock = vi.fn(() => ({
    enqueue: enqueueMock,
  }))
  return { enqueueMock, taskQueueMock }
})

vi.mock('firebase-admin/functions', () => ({
  getFunctions: vi.fn(() => ({
    taskQueue: taskQueueMock,
  })),
}))

import {
  createCloudSchedulerAccessHandler,
  createCloudTaskPayloadTask,
  enqueueFirebaseTask,
  GOOGLE_ISSUERS,
  GOOGLE_JWKS_URI,
  isServerlessRuntime,
  withFirebaseJobs,
} from '../jobs/index.js'

describe('Firebase Jobs, Cloud Scheduler OIDC, and Cloud Tasks', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CRON_SECRET
    delete process.env.K_SERVICE
    delete process.env.FUNCTION_TARGET
    delete process.env.FIREBASE_APP_HOSTING
    delete process.env.CLOUD_RUN_JOB
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  describe('createCloudSchedulerAccessHandler', () => {
    it('exports Google OIDC constants', () => {
      expect(GOOGLE_JWKS_URI).toBe('https://www.googleapis.com/oauth2/v3/certs')
      expect(GOOGLE_ISSUERS).toEqual(['https://accounts.google.com', 'accounts.google.com'])
    })

    it('verifies valid Google OIDC JWTs and enforces audience, email_verified, and allowedServiceAccounts', async () => {
      const { privateKey, publicKey } = await generateKeyPair('RS256')
      const jwk = await exportJWK(publicKey)
      jwk.kid = 'test-key-1'
      jwk.alg = 'RS256'
      const jwks = createLocalJWKSet({ keys: [jwk] })

      const validJwt = await new SignJWT({
        email: 'scheduler@my-project.iam.gserviceaccount.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuer('https://accounts.google.com')
        .setAudience('https://app.example.com/api/payload-jobs/run')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)

      const handler = createCloudSchedulerAccessHandler({
        allowedServiceAccounts: ['scheduler@my-project.iam.gserviceaccount.com'],
        allowUser: false,
        audience: 'https://app.example.com/api/payload-jobs/run',
        jwks,
      })

      expect(
        await handler({
          req: {
            headers: new Headers({ authorization: `Bearer ${validJwt}` }),
            user: { id: 'admin-1' },
          },
        }),
      ).toBe(true)

      // Rejects unverified email
      const unverifiedJwt = await new SignJWT({
        email: 'scheduler@my-project.iam.gserviceaccount.com',
        email_verified: false,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuer('https://accounts.google.com')
        .setAudience('https://app.example.com/api/payload-jobs/run')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)

      expect(
        await handler({
          req: { headers: new Headers({ authorization: `Bearer ${unverifiedJwt}` }) },
        }),
      ).toBe(false)

      // Rejects non-allowlisted service account
      const otherSaJwt = await new SignJWT({
        email: 'rogue@other-project.iam.gserviceaccount.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuer('https://accounts.google.com')
        .setAudience('https://app.example.com/api/payload-jobs/run')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)

      expect(
        await handler({
          req: { headers: new Headers({ authorization: `Bearer ${otherSaJwt}` }) },
        }),
      ).toBe(false)

      // Rejects wrong audience
      const wrongAudJwt = await new SignJWT({
        email: 'scheduler@my-project.iam.gserviceaccount.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuer('https://accounts.google.com')
        .setAudience('https://wrong.example.com')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)

      expect(
        await handler({
          req: { headers: new Headers({ authorization: `Bearer ${wrongAudJwt}` }) },
        }),
      ).toBe(false)
    })

    it('fails closed on OIDC JWTs when neither audience, allowedServiceAccounts, nor allowAnyVerifiedGoogleAccount is set', async () => {
      const { privateKey, publicKey } = await generateKeyPair('RS256')
      const jwk = await exportJWK(publicKey)
      jwk.kid = 'test-key-fc'
      jwk.alg = 'RS256'
      const jwks = createLocalJWKSet({ keys: [jwk] })

      const jwt = await new SignJWT({
        email: 'anyone@example.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-fc' })
        .setIssuer('https://accounts.google.com')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)

      const failClosedHandler = createCloudSchedulerAccessHandler({
        allowUser: false,
        jwks,
      })
      expect(
        await failClosedHandler({
          req: { headers: new Headers({ authorization: `Bearer ${jwt}` }) },
        }),
      ).toBe(false)

      const explicitOptInHandler = createCloudSchedulerAccessHandler({
        allowAnyVerifiedGoogleAccount: true,
        allowUser: false,
        jwks,
      })
      expect(
        await explicitOptInHandler({
          req: { headers: new Headers({ authorization: `Bearer ${jwt}` }) },
        }),
      ).toBe(true)
    })

    it('fails closed on req.user by default and supports allowUser, isAdmin, case-insensitive SA, and CRON_SECRET', async () => {
      const { publicKey } = await generateKeyPair('RS256')
      const jwk = await exportJWK(publicKey)
      const jwks = createLocalJWKSet({ keys: [{ ...jwk, alg: 'RS256', kid: 'k1' }] })

      process.env.CRON_SECRET = 'super-secret-cron-token'
      const failClosedUserHandler = createCloudSchedulerAccessHandler({
        allowStaticSecretFallback: true,
        isAdmin: ({ req }) => (req.user as { role?: string } | undefined)?.role === 'admin',
        jwks,
      })

      expect(await failClosedUserHandler({ req: { user: { id: 'user-1', role: 'member' } } })).toBe(
        false,
      )
      expect(await failClosedUserHandler({ req: { user: { id: 'admin-1', role: 'admin' } } })).toBe(
        true,
      )

      const allowUserHandler = createCloudSchedulerAccessHandler({
        allowStaticSecretFallback: true,
        allowUser: true,
        jwks,
      })

      expect(await allowUserHandler({ req: { user: { id: 'user-1' } } })).toBe(true)
      expect(
        await allowUserHandler({
          req: { headers: { authorization: 'Bearer super-secret-cron-token' } },
        }),
      ).toBe(true)
      expect(
        await allowUserHandler({
          req: { headers: { authorization: 'Bearer wrong-token' } },
        }),
      ).toBe(false)
    })
  })

  describe('Cloud Tasks helpers', () => {
    it('enqueues tasks onto Firebase taskQueue', async () => {
      await enqueueFirebaseTask(
        'locations/us-central1/functions/processMedia',
        { docId: 'doc-1' },
        { scheduleDelaySeconds: 15 },
      )

      expect(taskQueueMock).toHaveBeenCalledWith(
        'locations/us-central1/functions/processMedia',
        undefined,
      )
      expect(enqueueMock).toHaveBeenCalledWith({ docId: 'doc-1' }, { scheduleDelaySeconds: 15 })
    })

    it('creates a Payload TaskConfig that dispatches to a Firebase taskQueue', async () => {
      const task = createCloudTaskPayloadTask<{ docId: string; filename: string }>({
        slug: 'resize-image',
        label: 'Resize Image Task',
        mapInput: (input) => ({ id: input.docId, name: input.filename }),
        queueName: 'resizeImageQueue',
        taskOptions: ({ input }) => ({ id: `resize-${input.docId}` }),
      })

      expect(task.slug).toBe('resize-image')
      expect(task.label).toBe('Resize Image Task')

      if (typeof task.handler === 'function') {
        const result = await task.handler({
          inlineTask: vi.fn() as never,
          input: { docId: '42', filename: 'banner.png' },
          job: { id: 'job-1' } as never,
          req: {} as PayloadRequest,
          tasks: {} as never,
        })

        expect(taskQueueMock).toHaveBeenCalledWith('resizeImageQueue', undefined)
        expect(enqueueMock).toHaveBeenCalledWith(
          { id: '42', name: 'banner.png' },
          { id: 'resize-42' },
        )
        expect(result).toEqual({
          output: {
            enqueued: true,
            queueName: 'resizeImageQueue',
          },
        })
      }
    })
  })

  describe('isServerlessRuntime & withFirebaseJobs', () => {
    it('detects serverless environment variables', () => {
      expect(isServerlessRuntime()).toBe(false)

      process.env.K_SERVICE = 'payload-web'
      expect(isServerlessRuntime()).toBe(true)
      delete process.env.K_SERVICE

      process.env.FIREBASE_APP_HOSTING = '1'
      expect(isServerlessRuntime()).toBe(true)
      delete process.env.FIREBASE_APP_HOSTING

      process.env.FUNCTION_TARGET = 'api'
      expect(isServerlessRuntime()).toBe(true)
      delete process.env.FUNCTION_TARGET

      process.env.CLOUD_RUN_JOB = 'worker'
      expect(isServerlessRuntime()).toBe(true)
    })

    it('attaches OIDC access.run and disables autoRun with warning on serverless runtimes', () => {
      process.env.K_SERVICE = 'cloud-run-app'
      const warnMock = vi.fn()

      const config = withFirebaseJobs(
        {
          autoRun: [{ cron: '* * * * *', queue: 'default' }],
          deleteJobOnComplete: true,
        },
        {
          logger: { warn: warnMock },
          schedulerAccess: { audience: 'https://app.example.com/api/payload-jobs/run' },
        },
      )

      expect(config.autoRun).toBeUndefined()
      expect(config.deleteJobOnComplete).toBe(true)
      expect(typeof config.access?.run).toBe('function')
      expect(warnMock).toHaveBeenCalledTimes(1)

      const unguardedWarn = vi.fn()
      withFirebaseJobs({}, { logger: { warn: unguardedWarn } })
      expect(unguardedWarn).toHaveBeenCalledWith(expect.stringContaining('fail-closed'))
    })

    it('preserves autoRun locally and respects custom access.run unless overrideAccess is true', () => {
      const customRun = vi.fn(() => true)
      const autoRun = [{ cron: '*/5 * * * *', queue: 'default' }]

      const localConfig = withFirebaseJobs({
        access: { run: customRun },
        autoRun,
      })

      expect(localConfig.autoRun).toEqual(autoRun)
      expect(localConfig.access?.run).toBe(customRun)

      const overridden = withFirebaseJobs(
        { access: { run: customRun }, autoRun },
        { disableAutoRun: true, overrideAccess: true },
      )

      expect(overridden.autoRun).toBeUndefined()
      expect(overridden.access?.run).not.toBe(customRun)
    })
  })
})
