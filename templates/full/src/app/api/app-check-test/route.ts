import { createAppCheckMiddleware } from '@pamberton/plugin-firebase/app-check'

const verifyRequest = createAppCheckMiddleware({
  allowDebugBypass: process.env.FIREBASE_APP_CHECK_ALLOW_DEBUG_BYPASS === 'true',
})

export async function GET(request: Request) {
  const denied = await verifyRequest(request)
  if (denied) {
    return denied
  }
  return Response.json({ ok: true, verified: true })
}
