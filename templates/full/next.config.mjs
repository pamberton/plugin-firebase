import { withFirebaseAppHosting } from '@pamberton/plugin-firebase/apphosting'
import { withPayload } from '@payloadcms/next/withPayload'

/** @type {import('next').NextConfig} */
const nextConfig = {}

export default withFirebaseAppHosting(
  withPayload(nextConfig, { devBundleServerPackages: false }),
)
