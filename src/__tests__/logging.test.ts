import { describe, expect, it } from 'vitest'

import { createCronAccessHandler, createGcpLogger } from '../logging/index.js'

describe('Logging & Cron Helpers', () => {
  it('creates a GCP Pino logger instance and supports K_SERVICE fallback', () => {
    process.env.K_SERVICE = 'cloud-run-payload'
    const logger = createGcpLogger({ level: 'debug' })
    expect(logger).toBeDefined()
    expect(typeof logger.info).toBe('function')
    expect(typeof logger.error).toBe('function')
    delete process.env.K_SERVICE
  })

  describe('createCronAccessHandler', () => {
    it('allows access when user is present on request', () => {
      const handler = createCronAccessHandler()
      const req = { user: { id: 'admin-1' } }
      expect(handler({ req })).toBe(true)
    })

    it('denies access when user is present but allowUser is false', () => {
      const handler = createCronAccessHandler({ allowUser: false })
      const req = { user: { id: 'admin-1' } }
      expect(handler({ req })).toBe(false)
    })

    it('denies access when no authorization header and no secret matching', () => {
      const handler = createCronAccessHandler()
      const req = { headers: new Headers() }
      expect(handler({ req })).toBe(false)
    })

    it('allows access when valid Bearer token matches CRON_SECRET', () => {
      process.env.CRON_SECRET = 'my-secret-key-123'
      const handler = createCronAccessHandler()

      const reqWithHeaders = {
        headers: new Headers({
          authorization: 'Bearer my-secret-key-123',
        }),
      }
      expect(handler({ req: reqWithHeaders })).toBe(true)

      const reqWithObjectHeaders = {
        headers: {
          authorization: 'Bearer my-secret-key-123',
        },
      }
      expect(handler({ req: reqWithObjectHeaders })).toBe(true)
    })

    it('denies access when Bearer token does not match CRON_SECRET', () => {
      process.env.CRON_SECRET = 'my-secret-key-123'
      const handler = createCronAccessHandler()

      const req = {
        headers: new Headers({
          authorization: 'Bearer wrong-secret',
        }),
      }
      expect(handler({ req })).toBe(false)
    })
  })
})
