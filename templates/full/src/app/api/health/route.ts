import configPromise from '@payload-config'
import { getDatabasePhase, resolveFirebaseEnv } from '@pamberton/plugin-firebase'
import { getPayload } from 'payload'

export async function GET() {
  const payload = await getPayload({ config: configPromise })
  const env = resolveFirebaseEnv()

  return Response.json({
    collections: Object.keys(payload.collections),
    dbPhase: getDatabasePhase(),
    globals: payload.globals.config.map((g) => g.slug),
    projectId: env.projectId || null,
    status: 'ok',
    storageBucket: env.storageBucket || null,
  })
}
