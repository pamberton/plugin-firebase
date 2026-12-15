# Configuration & Environment Variables Reference

`@pamberton/plugin-firebase` allows configuration either programmatically via option objects or globally via environment variables.

---

## Environment Variables Matrix

| Variable Name | Type | Default Value | Description | Source File Reference |
| --- | --- | --- | --- | --- |
| `FIREBASE_ALLOW_SSO_SIGNUP` | `boolean` | `false` | When set to `'true'` or `'1'`, automatically creates a Payload user document upon first login with a new Firebase SSO identity. | [`src/index.ts`](../src/index.ts) |
| `FIREBASE_REQUIRE_EMAIL_VERIFIED` | `boolean` | `true` | Requires `decodedToken.email_verified === true` before linking an existing Payload user by email or auto-provisioning an SSO user with an email address. | [`src/index.ts`](../src/index.ts) |
| `FIREBASE_USERS_COLLECTION_SLUG` | `string` | `'users'` | Target Payload collection slug representing users. | [`src/index.ts`](../src/index.ts) |
| `NEXT_PUBLIC_FIREBASE_USERS_COLLECTION_SLUG` | `string` | — | Client-side target user collection slug override for the `BeforeLogin` SSO component. | [`src/components/BeforeLogin.tsx`](../src/components/BeforeLogin.tsx) |
| `FIREBASE_PLUGIN_PACKAGE_NAME` | `string` | `'@pamberton/plugin-firebase'` | Package specifier used in Payload importMap for Admin UI components. | [`src/index.ts`](../src/index.ts) |
| `FIREBASE_PLUGIN_DISABLED` | `boolean` | `false` | When `'true'` or `'1'`, disables auth strategy, sync hooks, endpoints, and admin UI components while retaining schema fields. | [`src/index.ts`](../src/index.ts) |
| `DATABASE_URL_OIDC` | `string` | — | Connection string used during Cloud Run runtime (`RUNTIME` phase), supporting `authMechanism=MONGODB-OIDC`. Overrides `DATABASE_URL` when present. | [`src/db/helpers.ts`](../src/db/helpers.ts) |
| `DATABASE_URL` | `string` | `mongodb://127.0.0.1:27017/payload` | Standard Payload database URL (used for SCRAM in Cloud Build `BUILD` phase, local dev, or external MongoDB). Localhost detection recognizes `127.0.0.1`, `localhost`, and IPv6 `::1`. | [`src/db/helpers.ts`](../src/db/helpers.ts) |
| `DATABASE_URL_BUILD` | `string` | — | Fallback connection string used during legacy Cloud Build static pre-rendering. | [`src/db/helpers.ts`](../src/db/helpers.ts) |
| `CRON_SECRET` | `string` | `'CRON_SECRET'` | Bearer token secret used by `createCronAccessHandler()` to authenticate Cloud Scheduler cron triggers. | [`src/logging/index.ts`](../src/logging/index.ts) |
| `SERVICE_NAME` | `string` | `'payload'` | Service name included in Cloud Logging payloads via `createGcpLogger()`. Defaults to `SERVICE_NAME`, Cloud Run's `K_SERVICE`, or `'payload'`. | [`src/logging/index.ts`](../src/logging/index.ts) |
| `FIREBASE_PROJECT_ID` | `string` | `'demo-project'` | GCP Project ID used by Firebase Admin SDK. | [`src/lib/firebase-admin.ts`](../src/lib/firebase-admin.ts) |
| `FIREBASE_AUTH_EMULATOR_HOST` | `string` | — | Host and port for Firebase Auth Emulator (e.g. `'127.0.0.1:9099'`) when testing locally with emulators. | [`src/lib/firebase-admin.ts`](../src/lib/firebase-admin.ts) |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | `string` | `'demo-project'` | Browser-accessible GCP Project ID for Client SDK initialization. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | `string` | `'demo-api-key'` | Web API key for Client Firebase SDK. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | `string` | `'demo-project.firebaseapp.com'` | Firebase Auth domain for client redirects and popups. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | `string` | `'demo-project.firebasestorage.app'` | Firebase Storage Bucket. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | `string` | — | Messaging Sender ID. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | `string` | — | Firebase Web App ID. | [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) |

---

## TypeScript Type Definitions

### 1. `FirebasePluginConfig`

Passed into [`firebasePlugin(options)`](../src/index.ts):

Defined at [`src/index.ts`](../src/index.ts) and exported from [`@pamberton/plugin-firebase/types`](../src/exports/types.ts):

```ts
export type FirebasePluginConfig = {
  /**
   * Set to true to allow user registration via SSO when logging in with a new email/firebaseUID.
   * Defaults to false.
   */
  allowSSOSignup?: boolean

  /**
   * Set to true to disable plugin hooks and auth strategies while preserving schema.
   */
  disabled?: boolean

  /**
   * Package specifier used in Payload importMap. Defaults to '@pamberton/plugin-firebase'.
   */
  packageName?: string

  /**
   * Require Firebase ID token email_verified claim to be true before linking accounts by email or auto-provisioning SSO users.
   * Defaults to true.
   */
  requireEmailVerified?: boolean

  /**
   * The slug of the collection representing users.
   * Defaults to 'users', process.env.FIREBASE_USERS_COLLECTION_SLUG, or config.admin.user.
   */
  usersCollectionSlug?: string
}
```

### 2. `FirebaseStrategyOptions`

Passed into [`createFirebaseStrategy(options)`](../src/auth/firebaseStrategy.ts):

```ts
export type FirebaseStrategyOptions = {
  allowSSOSignup?: boolean
  requireEmailVerified?: boolean
  usersCollectionSlug?: string
}
```

### 3. `FirebaseEndpointOptions`

Passed into [`firebaseLoginEndpoint(options)`](../src/endpoints/firebaseLogin.ts):

```ts
export type FirebaseEndpointOptions = {
  allowSSOSignup?: boolean
  requireEmailVerified?: boolean
  usersCollectionSlug?: string
}
```

### 4. `ResolvedFirebaseUserResult` & `isUserLocked`

Defined in [`src/auth/resolveFirebaseUser.ts`](../src/auth/resolveFirebaseUser.ts) and exported from `@pamberton/plugin-firebase` and `@pamberton/plugin-firebase/types`:

```ts
export type ResolvedFirebaseUserResult =
  | { success: true; user: Record<string, unknown> }
  | {
      reason: 'email_unverified' | 'sso_disabled' | 'uid_mismatch' | 'user_locked'
      success: false
    }

/**
 * Checks whether an account is currently locked based on lockUntil timestamp.
 */
export function isUserLocked(lockUntil?: null | string): boolean
```

### 5. `FirebaseDbOptions`

Passed into [`withFirebaseDb(adapterOptions, options)`](../src/db/withFirebaseDb.ts):

```ts
export interface FirebaseDbOptions {
  connectOptions?: Record<string, unknown>
  defaultUrl?: string
  firestore?: boolean
  url?: false | string
  [key: string]: unknown
}
```
