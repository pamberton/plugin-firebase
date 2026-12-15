# Database Configuration & Hosting Phases

When deploying Payload CMS 3.0 to **Firebase App Hosting** or **Google Cloud Run**, database authentication requirements differ significantly between build-time static page generation and server runtime execution. `@pamberton/plugin-firebase` provides database helpers and adapter wrappers to handle these environments seamlessly without brittle build wrappers.

---

## Architectural Problem & Dual-Variable Solution

### 1. Cloud Build Phase (`BUILD`)
During `next build`, Next.js pre-renders static pages (`generateStaticParams`). In Firebase App Hosting, Cloud Build build runners **do not** expose GCP Instance Metadata tokens. If Payload attempts to connect using GCP IAM keyless authentication (`MONGODB-OIDC`), the metadata lookup fails with a `404 Not Found` error during build time.

**Solution**: Set `DATABASE_URL` in `apphosting.yaml` with `availability: [BUILD]` pointing to a SCRAM-authenticated database user (`authMechanism=SCRAM-SHA-256`).

### 2. Cloud Run Runtime Phase (`RUNTIME`)
When servicing live client requests, Cloud Run containers access the GCP Instance Metadata Server (`http://169.254.169.254`). Secure, passwordless authentication using GCP IAM service accounts is performed without storing secrets in code.

**Solution**: Set `DATABASE_URL_OIDC` in `apphosting.yaml` with `availability: [RUNTIME]` specifying `authMechanism=MONGODB-OIDC`. At runtime, `DATABASE_URL_OIDC` takes priority and overrides `DATABASE_URL`.

### 3. Local Development Phase (`LOCAL_DEV`)
The native Firebase Emulator Suite (`firebase emulators:start`) only provides Firestore REST/gRPC endpoints and **does not provide a MongoDB wire protocol (`mongosh` proto)**. Payload requires a MongoDB wire protocol connection with replica set support for transactions.

**Solution**: Run the local MongoDB 7.0 replica set container (`rs0`) configured in [`compose.mongodb.yml`](../compose.mongodb.yml):
```bash
pnpm docker:db
```
When neither live connection string is populated (or `DATABASE_URL` points to a local address such as `127.0.0.1`, `localhost`, or IPv6 `::1`), Payload connects to `mongodb://127.0.0.1:27017/payload`.

---

## Database Helper Utilities (`helpers.ts`)

Exported from `@pamberton/plugin-firebase/db` and defined in [`src/db/helpers.ts`](../src/db/helpers.ts):

### `getDatabaseUrl(defaultUrl)`

Resolves database connection URLs in priority order:
1. `DATABASE_URL_OIDC` / `DATABASE_URI_OIDC`: Runtime GCP IAM keyless OIDC auth (overrides at runtime)
2. `DATABASE_URL` / `DATABASE_URI`: Standard Payload DB env var (SCRAM during Cloud Build or local dev)
3. `DATABASE_URL_BUILD`: Fallback for legacy Cloud Build configurations
4. `defaultUrl`: Default local replica set URL (`'mongodb://127.0.0.1:27017/payload'`)

```ts
export function getDatabaseUrl(defaultUrl: string = 'mongodb://127.0.0.1:27017/payload'): string {
  return (
    process.env.DATABASE_URL_OIDC ||
    process.env.DATABASE_URI_OIDC ||
    process.env.DATABASE_URL ||
    process.env.DATABASE_URI ||
    process.env.DATABASE_URL_BUILD ||
    defaultUrl
  )
}
```

### `getDatabasePhase()`

Identifies the active database configuration phase:
- `'RUNTIME'`: `DATABASE_URL_OIDC` is present (Cloud Run runtime)
- `'BUILD'`: Remote non-localhost URL (e.g. SCRAM) is active (Cloud Build or external DB)
- `'LOCAL_DEV'`: Localhost (`127.0.0.1`, `localhost`, `::1`) or fallback local MongoDB replica set

---

## Database Adapter Wrapper (`withFirebaseDb.ts`)

The [`withFirebaseDb()`](../src/db/withFirebaseDb.ts) function wraps `@payloadcms/db-mongodb`'s `mongooseAdapter`. It automatically resolves the database URL, applies Firestore compatibility options (`...compatibilityOptions.firestore`, `ensureIndexes: false`, and `autoIndex: false` in `connectOptions`) when connecting to Firestore endpoints (`firestore.goog:443`), and tunes connection pool limits for serverless execution:

```ts
import { buildConfig } from 'payload'
import { withFirebaseDb } from '@pamberton/plugin-firebase/db'
import { firebasePlugin } from '@pamberton/plugin-firebase'

export default buildConfig({
  db: withFirebaseDb(),
  plugins: [
    firebasePlugin(),
  ],
})
```

You can also import `compatibilityOptions` directly from `@pamberton/plugin-firebase/db`:

```ts
import { compatibilityOptions, withFirebaseDb } from '@pamberton/plugin-firebase/db'
```

---

## Deployment Configuration Example (`apphosting.yaml`)

```yaml
runConfig:
  minInstances: 0

env:
  # 1. SCRAM authentication during Cloud Build static pre-rendering
  - variable: DATABASE_URL
    value: mongodb://cloud-build:<PASSWORD>@<INSTANCE>.asia-southeast1.firestore.goog:443/payload?loadBalanced=true&tls=true&authMechanism=SCRAM-SHA-256&retryWrites=false
    availability:
      - BUILD

  # 2. Keyless GCP IAM OIDC authentication during Cloud Run runtime
  - variable: DATABASE_URL_OIDC
    value: mongodb://<INSTANCE>.asia-southeast1.firestore.goog:443/payload?loadBalanced=true&tls=true&retryWrites=false&authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:gcp,TOKEN_RESOURCE:FIRESTORE
    availability:
      - RUNTIME
```
