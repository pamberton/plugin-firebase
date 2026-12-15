# Brownfield Migration Guide (Existing Payload CMS 3.x App)

Use this guide when migrating an existing Payload CMS 3.x + Next.js application to Firebase App Hosting and Google Cloud services without breaking existing users, media URLs, or database schemas.

## 1. Install Required Packages

```bash
pnpm add @pamberton/plugin-firebase firebase firebase-admin
# Optional depending on features you adopt:
pnpm add @payloadcms/plugin-cloud-storage sharp
```

## 2. Generate App Hosting Config & Security Rules

```bash
# Public (once published):
npx @pamberton/plugin-firebase init --project <PROJECT_ID> --db mongodb
# Or --db postgres for Cloud SQL PostgreSQL
```

This writes `apphosting.yaml`, `apphosting.emulator.yaml`, `firestore.rules`, and `storage.rules` (skipping existing files unless `--force` is passed).

## 3. Wrap `next.config.mjs`

Wrap your existing `withPayload(...)` config with `withFirebaseAppHosting()`:

```js
import { withFirebaseAppHosting } from '@pamberton/plugin-firebase/apphosting'
import { withPayload } from '@payloadcms/next/withPayload'

const nextConfig = {}

export default withFirebaseAppHosting(
  withPayload(nextConfig, { devBundleServerPackages: false }),
)
```

Why:
- Locally, `withFirebaseAppHosting()` reads `apphosting.yaml` + `apphosting.emulator.yaml` so you have a single source of truth for env vars.
- On Cloud Build, it maps App Hosting's auto-injected `FIREBASE_WEBAPP_CONFIG` JSON into `NEXT_PUBLIC_FIREBASE_*` automatically.

## 4. Database Migration

### Migrating MongoDB (`@payloadcms/db-mongodb`) to Firestore Enterprise
Replace `mongooseAdapter(...)` with `withFirebaseDb()`:
```ts
import { withFirebaseDb } from '@pamberton/plugin-firebase/db'

db: withFirebaseDb()
```
- `withFirebaseDb()` automatically applies `compatibilityOptions.firestore` and sets `ensureIndexes: false` / `autoIndex: false` when connecting to `*.firestore.goog` so Cloud Run never fails with `datastore.indexes.create`.
- Provide `DATABASE_URL` (`SCRAM-SHA-256`, `availability: [BUILD]`) for Cloud Build and `DATABASE_URL_OIDC` (`MONGODB-OIDC`, `availability: [RUNTIME]`) for Cloud Run.

### Migrating PostgreSQL (`@payloadcms/db-postgres`) to Cloud SQL
Replace `postgresAdapter(...)` with `withFirebasePostgresDb()`:
```ts
import { withFirebasePostgresDb } from '@pamberton/plugin-firebase/db/postgres'

db: withFirebasePostgresDb({
  sqlConnect: {
    enabled: true, // Guards against Drizzle push: true colliding with SQL Connect schema.gql
  },
})
```
- Automatically strips `connectionString` and routes via `/cloudsql/<CLOUD_SQL_CONNECTION_NAME>` Unix sockets when configured.
- Defaults `push: false` in `RUNTIME` / `production` to protect production schemas.

## 5. User & Auth Migration

1. Add `firebasePlugin({ allowSSOSignup: false, requireEmailVerified: true })` to `plugins`.
2. Payload automatically adds a read-only `firebaseUID` field to your auth collection (`users` or `config.admin.user`).
3. **Existing Users**:
   - Existing email/password users continue to work via Payload JWT cookies.
   - When an existing user signs in via Google/GitHub/Microsoft/Apple SSO with a verified email matching their Payload record, `resolveFirebaseUser` links their `firebaseUID` automatically.
   - If an existing user already has a *different* `firebaseUID`, login is rejected with `uid_mismatch` to prevent account takeover.
4. **Batch Scripts / Backfills**:
   - Pass `context: { skipFirebaseSync: true }` to `payload.create` / `payload.update` / `payload.delete` whenever running migrations that shouldn't mutate Firebase Auth.

## 6. Storage, Jobs, and Logging Migration

- **Local Disk Uploads -> Private Firebase Storage**:
  Add `firebaseStorage({ bucket, collections: { media: true } })`. Private signed URLs are enabled by default and `firebaseStorageDownloadTokens` is blocked.
- **In-Process `jobs.autoRun` -> Cloud Scheduler OIDC + Cloud Tasks**:
  Wrap `jobs: withFirebaseJobs(existingJobs, { schedulerAccess: { audience: 'https://<YOUR_APP_URL>' } })`. `autoRun` is automatically disabled when `K_SERVICE` or `FIREBASE_APP_HOSTING` is set, and `/api/payload-jobs/run` + `/api/payload-jobs/handle-schedules` enforce fail-closed Google OIDC verification.
- **Logging**:
  Add `...(isServerlessRuntime() ? { logger: createGcpLogger() } : {})` for structured GCP Cloud Logging.
- **Email**:
  Keep your existing REST/SMTP Payload email adapter (e.g. `@payloadcms/email-resend`, `@payloadcms/email-nodemailer`). Do not migrate onto `firestore-send-email` (sunsets March 31, 2027).
