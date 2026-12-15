import type { CollectionBeforeChangeHook, CollectionConfig, PayloadRequest } from 'payload'

/**
 * Configuration options for the Payload FCM device tokens collection.
 */
export interface DeviceTokensCollectionOptions {
  /**
   * Custom Payload access control overrides for the collection.
   * Defaults to owner-scoped access (`user === req.user.id`) with optional `isAdmin` bypass.
   */
  access?: CollectionConfig['access']
  /**
   * Custom Payload admin panel configuration overrides.
   */
  admin?: CollectionConfig['admin']
  /**
   * Optional predicate used by default access control and `beforeChange` hooks to identify admins.
   */
  isAdmin?: (args: { req: PayloadRequest }) => boolean
  /**
   * Collection slug. Defaults to `'device-tokens'`.
   */
  slug?: string
  /**
   * Slug of the users collection linked via the `user` relationship field. Defaults to `'users'`.
   */
  usersCollectionSlug?: string
}

/**
 * Creates a Payload `CollectionConfig` for storing Firebase Cloud Messaging (FCM) device tokens.
 */
export function createDeviceTokensCollection(
  options: DeviceTokensCollectionOptions = {},
): CollectionConfig {
  const slug = options.slug || 'device-tokens'
  const usersCollectionSlug = options.usersCollectionSlug || 'users'

  const ownerOrAdminAccess = ({ req }: { req: PayloadRequest }) => {
    if (!req?.user) {
      return false
    }
    if (options.isAdmin?.({ req })) {
      return true
    }
    const userCollection = (req.user as { collection?: string }).collection
    if (userCollection && userCollection !== usersCollectionSlug) {
      return false
    }
    return {
      user: {
        equals: req.user.id,
      },
    }
  }

  const defaultAccess: NonNullable<CollectionConfig['access']> = {
    create: ({ req }) => Boolean(req?.user),
    delete: ownerOrAdminAccess,
    read: ownerOrAdminAccess,
    update: ownerOrAdminAccess,
  }

  const bindTokenOwnerHook: CollectionBeforeChangeHook = ({ data, operation, req }) => {
    if (
      (operation === 'create' || operation === 'update') &&
      req?.user &&
      !options.isAdmin?.({ req })
    ) {
      return {
        ...data,
        user: req.user.id,
      }
    }
    return data
  }

  return {
    slug,
    access: options.access ?? defaultAccess,
    admin: {
      useAsTitle: 'token',
      ...options.admin,
    },
    fields: [
      {
        name: 'token',
        type: 'text',
        index: true,
        required: true,
        unique: true,
      },
      {
        name: 'user',
        type: 'relationship',
        index: true,
        relationTo: usersCollectionSlug,
      },
      {
        name: 'platform',
        type: 'select',
        options: [
          {
            label: 'iOS',
            value: 'ios',
          },
          {
            label: 'Android',
            value: 'android',
          },
          {
            label: 'Web',
            value: 'web',
          },
        ],
        required: true,
      },
      {
        name: 'topics',
        type: 'text',
        hasMany: true,
      },
      {
        name: 'active',
        type: 'checkbox',
        defaultValue: true,
        index: true,
      },
      {
        name: 'lastSeenAt',
        type: 'date',
      },
    ],
    hooks: {
      beforeChange: [bindTokenOwnerHook],
    },
  }
}
