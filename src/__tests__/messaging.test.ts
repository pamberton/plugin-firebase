import type { PayloadRequest } from 'payload'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createDeviceTokensCollection,
  createSendPushNotificationTask,
  FCM_MULTICAST_LIMIT,
  FCM_TOPIC_MANAGEMENT_LIMIT,
  PERMANENTLY_INVALID_FCM_CODES,
  sendMulticastChunked,
  sendTopicNotification,
  subscribeTokensToTopic,
  unsubscribeTokensFromTopic,
} from '../messaging/index.js'

const mockSend = vi.fn()
const mockSendEachForMulticast = vi.fn()
const mockSubscribeToTopic = vi.fn()
const mockUnsubscribeFromTopic = vi.fn()

vi.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({
    send: mockSend,
    sendEachForMulticast: mockSendEachForMulticast,
    subscribeToTopic: mockSubscribeToTopic,
    unsubscribeFromTopic: mockUnsubscribeFromTopic,
  }),
}))

describe('Firebase Cloud Messaging helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('exposes expected FCM batch limit and invalid error code constants', () => {
    expect(FCM_MULTICAST_LIMIT).toBe(500)
    expect(FCM_TOPIC_MANAGEMENT_LIMIT).toBe(1000)
    expect(PERMANENTLY_INVALID_FCM_CODES.has('messaging/registration-token-not-registered')).toBe(
      true,
    )
    expect(PERMANENTLY_INVALID_FCM_CODES.has('messaging/invalid-registration-token')).toBe(true)
  })

  describe('sendMulticastChunked', () => {
    it('returns zeroed result without calling FCM when no valid tokens remain', async () => {
      const result = await sendMulticastChunked({
        notification: { body: 'Hi', title: 'Test' },
        tokens: ['', '   '],
      })

      expect(result).toEqual({
        batchCount: 0,
        failureCount: 0,
        failures: [],
        invalidTokens: [],
        successCount: 0,
      })
      expect(mockSendEachForMulticast).not.toHaveBeenCalled()
    })

    it('deduplicates tokens, chunks into batches of 500, and reports permanently invalid tokens', async () => {
      const tokens = Array.from({ length: 1050 }, (_, idx) => `tok-${idx}`)
      // Add duplicates and blank strings
      tokens.push('tok-0', 'tok-10', '  ')

      mockSendEachForMulticast.mockImplementation((message: { tokens: string[] }) => {
        const responses = message.tokens.map((token) => {
          if (token === 'tok-1') {
            return {
              error: {
                code: 'messaging/registration-token-not-registered',
                message: 'Token unregistered',
              },
              success: false,
            }
          }
          if (token === 'tok-502') {
            return {
              error: {
                code: 'messaging/invalid-registration-token',
                message: 'Invalid token',
              },
              success: false,
            }
          }
          if (token === 'tok-1005') {
            return {
              error: {
                code: 'messaging/internal-error',
                message: 'Transient failure',
              },
              success: false,
            }
          }
          return { messageId: `msg-${token}`, success: true }
        })

        const failureCount = responses.filter((r) => !r.success).length
        return Promise.resolve({
          failureCount,
          responses,
          successCount: responses.length - failureCount,
        })
      })

      const onInvalidTokens = vi.fn()

      const result = await sendMulticastChunked({
        data: { type: 'alert' },
        dryRun: true,
        notification: { body: 'Body', title: 'Title' },
        onInvalidTokens,
        tokens,
      })

      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(3)
      expect(mockSendEachForMulticast.mock.calls[0]?.[0].tokens).toHaveLength(500)
      expect(mockSendEachForMulticast.mock.calls[1]?.[0].tokens).toHaveLength(500)
      expect(mockSendEachForMulticast.mock.calls[2]?.[0].tokens).toHaveLength(50)
      expect(mockSendEachForMulticast.mock.calls[0]?.[1]).toBe(true)

      expect(result.batchCount).toBe(3)
      expect(result.successCount).toBe(1047)
      expect(result.failureCount).toBe(3)
      expect(result.invalidTokens).toEqual(['tok-1', 'tok-502'])
      expect(result.failures).toHaveLength(3)
      expect(onInvalidTokens).toHaveBeenCalledTimes(1)
      expect(onInvalidTokens).toHaveBeenCalledWith(['tok-1', 'tok-502'])
    })
  })

  describe('topic messaging and subscriptions', () => {
    it('sends topic notifications via getMessaging().send', async () => {
      mockSend.mockResolvedValueOnce('projects/demo/messages/123')

      const messageId = await sendTopicNotification({
        dryRun: false,
        notification: { body: 'Breaking news', title: 'Alert' },
        topic: 'news',
      })

      expect(messageId).toBe('projects/demo/messages/123')
      expect(mockSend).toHaveBeenCalledWith(
        {
          notification: { body: 'Breaking news', title: 'Alert' },
          topic: 'news',
        },
        false,
      )
    })

    it('chunks subscribeTokensToTopic and unsubscribeTokensFromTopic at 1000 tokens', async () => {
      const tokens = Array.from({ length: 2100 }, (_, i) => `t-${i}`)
      mockSubscribeToTopic.mockImplementation((chunk: string[]) =>
        Promise.resolve({
          errors: chunk.includes('t-1005')
            ? [{ error: { code: 'messaging/invalid-argument', message: 'Bad' }, index: 5 }]
            : [],
          failureCount: chunk.includes('t-1005') ? 1 : 0,
          successCount: chunk.includes('t-1005') ? chunk.length - 1 : chunk.length,
        }),
      )
      mockUnsubscribeFromTopic.mockImplementation((chunk: string[]) =>
        Promise.resolve({
          errors: [],
          failureCount: 0,
          successCount: chunk.length,
        }),
      )

      const subRes = await subscribeTokensToTopic(tokens, 'updates')
      expect(mockSubscribeToTopic).toHaveBeenCalledTimes(3)
      expect(mockSubscribeToTopic.mock.calls[0]?.[0]).toHaveLength(1000)
      expect(mockSubscribeToTopic.mock.calls[1]?.[0]).toHaveLength(1000)
      expect(mockSubscribeToTopic.mock.calls[2]?.[0]).toHaveLength(100)
      expect(subRes.batchCount).toBe(3)
      expect(subRes.successCount).toBe(2099)
      expect(subRes.failureCount).toBe(1)
      expect(subRes.errors[0]?.index).toBe(1005)

      const unsubRes = await unsubscribeTokensFromTopic(tokens, 'updates')
      expect(mockUnsubscribeFromTopic).toHaveBeenCalledTimes(3)
      expect(unsubRes.successCount).toBe(2100)
      expect(unsubRes.failureCount).toBe(0)
    })
  })

  describe('createDeviceTokensCollection', () => {
    it('builds default device-tokens collection config with owner-scoped access and fields', () => {
      const col = createDeviceTokensCollection()
      expect(col.slug).toBe('device-tokens')

      const fieldNames = col.fields.map((f) => ('name' in f ? f.name : undefined))
      expect(fieldNames).toEqual(['token', 'user', 'platform', 'topics', 'active', 'lastSeenAt'])

      const userField = col.fields.find((f) => 'name' in f && f.name === 'user')
      expect(userField).toMatchObject({ type: 'relationship', relationTo: 'users' })

      // Default access control restricts tokens to authenticated owners
      expect(col.access?.create?.({ req: {} as PayloadRequest })).toBe(false)
      expect(
        col.access?.create?.({ req: { user: { id: 'u1' } } as unknown as PayloadRequest }),
      ).toBe(true)
      expect(col.access?.read?.({ req: {} as PayloadRequest })).toBe(false)
      expect(
        col.access?.read?.({ req: { user: { id: 'u1' } } as unknown as PayloadRequest }),
      ).toEqual({
        user: { equals: 'u1' },
      })

      // Admin bypass & beforeChange owner binding
      const adminCol = createDeviceTokensCollection({
        isAdmin: ({ req }) => (req.user as { role?: string } | undefined)?.role === 'admin',
      })
      expect(
        adminCol.access?.read?.({
          req: { user: { id: 'a1', role: 'admin' } } as unknown as PayloadRequest,
        }),
      ).toBe(true)
      const hook = adminCol.hooks?.beforeChange?.[0]
      expect(
        hook?.({
          collection: {} as never,
          context: {},
          data: { token: 't1', user: 'someone-else' },
          operation: 'create',
          req: { user: { id: 'u1', role: 'member' } } as unknown as PayloadRequest,
        }),
      ).toEqual({ token: 't1', user: 'u1' })

      // Update also enforces owner binding for non-admins to prevent reassignment hijack
      expect(
        hook?.({
          collection: {} as never,
          context: {},
          data: { user: 'victim-user' },
          operation: 'update',
          req: { user: { id: 'u1', role: 'member' } } as unknown as PayloadRequest,
        }),
      ).toEqual({ user: 'u1' })

      // Cross-collection non-admin user is denied access
      expect(
        adminCol.access?.read?.({
          req: { user: { id: 'c1', collection: 'customers' } } as unknown as PayloadRequest,
        }),
      ).toBe(false)
    })

    it('allows customizing slug, usersCollectionSlug, access, and admin', () => {
      const readAccess = () => true
      const col = createDeviceTokensCollection({
        slug: 'push-devices',
        access: { read: readAccess },
        admin: { group: 'Messaging' },
        usersCollectionSlug: 'members',
      })

      expect(col.slug).toBe('push-devices')
      expect(col.access?.read).toBe(readAccess)
      expect(col.admin?.group).toBe('Messaging')
      const userField = col.fields.find((f) => 'name' in f && f.name === 'user')
      expect(userField).toMatchObject({ relationTo: 'members' })
    })
  })

  describe('createSendPushNotificationTask', () => {
    it('configures default slug, retries, inputSchema, and outputSchema', () => {
      const task = createSendPushNotificationTask()
      expect(task.slug).toBe('firebase-send-push')
      expect(task.retries).toBe(2)
      expect(task.inputSchema?.map((f) => ('name' in f ? f.name : ''))).toEqual([
        'title',
        'body',
        'topic',
        'tokens',
        'userIds',
        'data',
        'dryRun',
      ])
      expect(task.outputSchema?.map((f) => ('name' in f ? f.name : ''))).toEqual([
        'successCount',
        'failureCount',
        'purgedTokenCount',
        'messageId',
      ])
    })

    it('sends topic notifications when input.topic is provided', async () => {
      mockSend.mockResolvedValueOnce('msg-topic-1')
      const task = createSendPushNotificationTask()
      const handler = task.handler as Exclude<typeof task.handler, string>

      const result = await handler({
        inlineTask: vi.fn() as never,
        input: {
          body: 'Hello topic',
          data: { count: 3, link: '/inbox' },
          dryRun: true,
          title: 'Topic Push',
          topic: 'announcements',
        },
        job: {} as never,
        req: {} as PayloadRequest,
        tasks: {} as never,
      })

      expect(mockSend).toHaveBeenCalledWith(
        {
          data: { count: '3', link: '/inbox' },
          notification: { body: 'Hello topic', title: 'Topic Push' },
          topic: 'announcements',
        },
        true,
      )
      expect(result).toEqual({
        output: {
          failureCount: 0,
          messageId: 'msg-topic-1',
          purgedTokenCount: 0,
          successCount: 1,
        },
      })
    })

    it('resolves user device tokens and deactivates invalid tokens by default', async () => {
      const findSpy = vi.fn().mockResolvedValueOnce({
        docs: [{ token: 'user-tok-1' }, { token: 'user-tok-2' }],
      })
      const updateSpy = vi.fn().mockResolvedValueOnce({
        docs: [{ id: 'dt-2' }],
      })

      mockSendEachForMulticast.mockResolvedValueOnce({
        failureCount: 1,
        responses: [
          { messageId: 'm1', success: true },
          {
            error: {
              code: 'messaging/registration-token-not-registered',
              message: 'Not registered',
            },
            success: false,
          },
        ],
        successCount: 1,
      })

      const task = createSendPushNotificationTask()
      const handler = task.handler as Exclude<typeof task.handler, string>

      const req = {
        payload: {
          find: findSpy,
          update: updateSpy,
        },
      } as unknown as PayloadRequest

      const result = await handler({
        inlineTask: vi.fn() as never,
        input: {
          body: 'Welcome',
          title: 'Hi',
          userIds: ['user-1'],
        },
        job: {} as never,
        req,
        tasks: {} as never,
      })

      expect(findSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'device-tokens',
          where: {
            active: { equals: true },
            user: { in: ['user-1'] },
          },
        }),
      )
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'device-tokens',
          data: { active: false },
          where: { token: { in: ['user-tok-2'] } },
        }),
      )
      expect(result).toEqual({
        output: {
          failureCount: 1,
          purgedTokenCount: 1,
          successCount: 1,
        },
      })
    })

    it('deletes invalid tokens when purgeMode is set to delete', async () => {
      const deleteSpy = vi.fn().mockResolvedValueOnce({
        docs: [{ id: 'dt-bad' }],
      })

      mockSendEachForMulticast.mockResolvedValueOnce({
        failureCount: 1,
        responses: [
          {
            error: {
              code: 'messaging/invalid-registration-token',
              message: 'Bad token',
            },
            success: false,
          },
        ],
        successCount: 0,
      })

      const task = createSendPushNotificationTask({
        deviceTokensSlug: 'custom-tokens',
        purgeMode: 'delete',
      })
      const handler = task.handler as Exclude<typeof task.handler, string>

      const req = {
        payload: {
          delete: deleteSpy,
        },
      } as unknown as PayloadRequest

      const result = await handler({
        inlineTask: vi.fn() as never,
        input: {
          body: 'Body',
          title: 'Title',
          tokens: ['bad-tok'],
        },
        job: {} as never,
        req,
        tasks: {} as never,
      })

      expect(deleteSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: 'custom-tokens',
          where: { token: { in: ['bad-tok'] } },
        }),
      )
      expect(result).toEqual({
        output: {
          failureCount: 1,
          purgedTokenCount: 1,
          successCount: 0,
        },
      })
    })

    it('chunks invalid token purges in batches of 500', async () => {
      const tokens = Array.from({ length: 650 }, (_, idx) => `bad-${idx}`)
      mockSendEachForMulticast.mockImplementation((msg: { tokens: string[] }) =>
        Promise.resolve({
          failureCount: msg.tokens.length,
          responses: msg.tokens.map(() => ({
            error: {
              code: 'messaging/registration-token-not-registered',
              message: 'Unregistered',
            },
            success: false,
          })),
          successCount: 0,
        }),
      )

      const updateSpy = vi
        .fn()
        .mockImplementation(({ where }: { where: { token: { in: string[] } } }) =>
          Promise.resolve({ docs: where.token.in.map((t) => ({ id: t })) }),
        )

      const task = createSendPushNotificationTask()
      const handler = task.handler as Exclude<typeof task.handler, string>

      const result = await handler({
        inlineTask: vi.fn() as never,
        input: { body: 'Hi', title: 'Test', tokens },
        job: {} as never,
        req: { payload: { update: updateSpy } } as unknown as PayloadRequest,
        tasks: {} as never,
      })

      expect(updateSpy).toHaveBeenCalledTimes(2)
      expect(updateSpy.mock.calls[0]?.[0].where.token.in).toHaveLength(500)
      expect(updateSpy.mock.calls[1]?.[0].where.token.in).toHaveLength(150)
      expect(result).toEqual({
        output: {
          failureCount: 650,
          purgedTokenCount: 650,
          successCount: 0,
        },
      })
    })
  })
})
