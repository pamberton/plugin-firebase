import { createRemoteConfigServerCache } from '@pamberton/plugin-firebase/remote-config'

const remoteConfigCache = createRemoteConfigServerCache({
  defaultConfig: {
    bannerText: 'Welcome',
    featuredLimit: 5,
    maintenanceMode: false,
  },
  templateType:
    process.env.FIREBASE_REMOTE_CONFIG_TEMPLATE_TYPE === 'client' ? 'client' : 'server',
  ttlMs: 60_000,
})

export async function GET() {
  const [bannerText, featuredLimit, maintenanceMode] = await Promise.all([
    remoteConfigCache.getString('bannerText'),
    remoteConfigCache.getNumber('featuredLimit'),
    remoteConfigCache.getBoolean('maintenanceMode'),
  ])

  return Response.json({
    cacheStats: remoteConfigCache.getStats(),
    values: {
      bannerText,
      featuredLimit,
      maintenanceMode,
    },
  })
}
