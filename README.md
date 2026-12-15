# `@pamberton/plugin-firebase`

Payload 3.0 CMS plugin providing seamless integration with **Google Firebase & Google Cloud Platform**: Firebase Authentication & Custom Claims RBAC, bi-directional user sync, private Cloud Storage with V4 signed URLs, Firebase App Check, App Hosting env passing (`apphosting.yaml` + `FIREBASE_WEBAPP_CONFIG`), Cloud Scheduler OIDC + Cloud Tasks, Gen 2 Cloud Functions media resize & moderation kit, Remote Config Global sync & cache, FCM push notifications, Firestore CQRS & Vector RAG, Cloud SQL PostgreSQL, and starter templates + CLI.

---

## 1. Features & Architecture

- **Dual-Token Authentication & Custom Claims RBAC**: Authenticate API requests using Firebase ID Tokens (`Authorization: Bearer <idToken>`) or Payload JWT session cookies (`payload-token`), with `createCustomClaimsSyncHook` enforcing the 1,000-byte Firebase limit.
- **Native Payload 3.x Session Support**: Full compatibility with Payload 3.x `useSessions` tracking session IDs (`sid` / `_sid`), pruning expired sessions, respecting account lock status (`isUserLocked`), executing `beforeLogin`/`afterLogin` hooks, and generating standard Payload cookies.
- **Bi-Directional User Synchronization**: Automatically mirror user creation, profile updates (email, password, display name), and deletions between Payload CMS and Firebase Auth, with sync bypass context flags (`req.context.skipFirebaseSync`).
- **Admin Panel Multi-Provider SSO**: Injects a theme-aware SSO component (`Google`, `GitHub`, `Microsoft`, `Apple`) into the Payload Admin login screen with optional Firebase App Check headers.
- **Private Cloud Storage (`@pamberton/plugin-firebase/storage`)**: `@payloadcms/plugin-cloud-storage` adapter enforcing Uniform Bucket-Level Access (UBLA) compatibility, V4 signed URLs, and download token protection.
- **Firebase App Check (`@pamberton/plugin-firebase/app-check`)**: Endpoint wrappers (`withAppCheck`), Next.js Node.js middleware (`createAppCheckMiddleware`), replay protection (`consume: true`), and browser initialization helpers.
- **App Hosting Env Passing & Build Optimizations (`@pamberton/plugin-firebase/apphosting`)**: `withFirebaseAppHosting()` Next.js config wrapper (also disabling throwaway Turbopack FS build caches and duplicate `tsc` on `FIREBASE_APP_HOSTING=1`), `pruneAppHostingBuild()` / `prune:apphosting` guarded CNB workspace pruner, `loadAppHostingEnv()`, `generateAppHostingYaml()`, and automatic `FIREBASE_WEBAPP_CONFIG` / `FIREBASE_CONFIG` resolution.
- **Serverless Jobs & Cloud Tasks (`@pamberton/plugin-firebase/jobs`)**: Disables in-process `autoRun` on Cloud Run/App Hosting, enforces fail-closed Google OIDC verification on `/api/payload-jobs/run` & `/handle-schedules`, and dispatches tasks to Gen 2 `onTaskDispatched` functions.
- **Gen 2 Media Functions & HMAC Webhooks (`@pamberton/plugin-firebase/functions`)**: `sharp` image resizing, Cloud Vision SafeSearch moderation, and signed `/api/firebase/media-callback` updates.
- **Remote Config, FCM & Firestore CQRS / Vector RAG**: Sync Payload Globals to Remote Config with single-flight TTL server caching, manage FCM `device-tokens` with 500-token chunking & invalid-token purging, project collections to Firestore (`publishedOnly`), and run `<= 2,048`-dim k-NN vector searches.
- **Database Adapters (`@pamberton/plugin-firebase/db` & `./db/postgres`)**: `withFirebaseDb()` for dual-phase Firestore Enterprise (SCRAM build + IAM OIDC runtime) and `withFirebasePostgresDb()` for Cloud SQL PostgreSQL with SQL Connect DDL isolation.
- **Starter Templates, CLI & Agent Skill**: Payload-style template scaffolding (`create`, `init`, `generate:apphosting`) and an installable `payload-firebase` Agent Skill.

---

## 1.1 Starter Templates, CLI & Agent Skill

### Template & App Hosting CLI

```bash
# List available templates ("full" and "minimal")
npx @pamberton/plugin-firebase templates

# Scaffold a cleanslate Payload + Firebase app
npx @pamberton/plugin-firebase create my-cms --template full --db mongodb --project your-firebase-project-id --region asia-southeast1

# Brownfield: add apphosting.yaml, apphosting.emulator.yaml, and security rules to an existing Payload app
npx @pamberton/plugin-firebase init --project your-firebase-project-id --db postgres

# Generate apphosting.yaml directly
npx @pamberton/plugin-firebase generate:apphosting --project your-firebase-project-id --features auth,storage,jobs,remote-config

# Guarded post-build pruner for Firebase App Hosting (no-op unless all 3 CNB markers are set)
npx @pamberton/plugin-firebase prune:apphosting
```

### Installable Agent Skill (`payload-firebase`)

An Agent Skill covering both **cleanslate setup** and **brownfield migration** (including real-world GCP/Firebase troubleshooting documented in [Deployment Audit](./docs/deployment-audit.md)) lives in [`skills/payload-firebase/`](./skills/payload-firebase/SKILL.md):

```bash
npx skills add pamberton/plugin-firebase --skill payload-firebase
```

---

## 2. Database Lifecycle Phases & Architecture

When deploying Payload CMS 3.0 to **Firebase App Hosting** or **Google Cloud Run** using Firestore's MongoDB wire protocol, database connection and networking requirements differ across build-time static pre-rendering, live container runtime, and local development:

| Phase | DB Mechanism | Active Env Var | Network Context & Behavior |
| :--- | :--- | :--- | :--- |
| **Local Dev** | Local MongoDB ReplicaSet (`compose.mongodb.yml`) | `DATABASE_URL` (default: `mongodb://127.0.0.1:27017/payload`) | Firebase Emulator Suite lacks `mongosh` wire proto; local Docker replica set (`rs0`) provides full transaction support. |
| **Cloud Build** (Pre-rendering) | Firestore SCRAM-SHA-256 Auth | `DATABASE_URL` (`availability: [BUILD]`) | Cloud Build workers cannot reach the GCP Instance Metadata Server (`169.254.169.254`); SCRAM password auth is required. |
| **Cloud Run** (Runtime) | Firestore MONGODB-OIDC Keyless Auth | `DATABASE_URL_OIDC` (`availability: [RUNTIME]`) | Cloud Run containers reach the metadata server; keyless IAM OIDC tokens are used without storing passwords in containers. |

### Key Caveats & Requirements

1. **Local Development (No Mongo Wire Proto in Firebase Emulators)**:
   The native Firebase Emulator Suite (`firebase emulators:start`) only provides Firestore REST/gRPC endpoints and **does not provide a MongoDB wire protocol (`mongosh`)**. Because Payload requires MongoDB wire protocol support with replica set transactions, local development uses a local MongoDB replica set (e.g. via [`compose.mongodb.yml`](./compose.mongodb.yml) and `pnpm docker:db`).
2. **Cloud Build Phase (OIDC Network Limitation)**:
   During `next build` static page generation, Cloud Build runners do not expose GCP Instance Metadata tokens. Standard `MONGODB-OIDC` authentication fails with a `404 Not Found`. A SCRAM connection string (`DATABASE_URL`) generated from Firebase Firestore MongoDB must be provided during build time and interpolated via environment variables.
3. **Cloud Run Runtime Phase (IAM OIDC Keyless Security)**:
   In production containers, the GCP Instance Metadata Server is accessible. The plugin automatically prioritizes `DATABASE_URL_OIDC` over `DATABASE_URL` via `getDatabaseUrl()` for passwordless IAM authentication.
4. **Firestore Compatibility & Runtime Index Creation (`datastore.indexes.create`)**:
   When connecting to Firestore's MongoDB compatibility layer, dynamic index creation (`createIndex` / `ensureIndexes`) via the MongoDB wire protocol fails with:
   ```
   IAM authority does not have the permission 'datastore.indexes.create' required for action v1-FirestoreAdmin-CreateIndex
   ```
   Cloud Run runtime service accounts do not (and should not) have `datastore.indexes.create` permission, because Firestore composite indexes are provisioned asynchronously out-of-band (e.g. via `firestore.indexes.json` or Google Cloud Console / Terraform).
   [`withFirebaseDb()`](./src/db/withFirebaseDb.ts) automatically resolves this by:
   - Detecting Firestore endpoints (`*.firestore.goog`, `TOKEN_RESOURCE:FIRESTORE`, or explicit `{ firestore: true }`).
   - Applying Payload's recommended `compatibilityOptions.firestore` (`ensureIndexes: false`, `disableIndexHints: true`, `useAlternativeDropDatabase: true`, `useBigIntForNumberIDs: true`, `useJoinAggregations: false`, and `usePipelineInSortLookup: false`).
   - Setting `autoIndex: false` in `connectOptions` to prevent Mongoose from attempting background schema index creation.
   - Enforcing `ensureIndexes: false` even if boilerplate config templates pass `{ ensureIndexes: true }`.

---

## 3. Installation & Dependencies

In your Payload 3.0 project directory:

```bash
pnpm add @pamberton/plugin-firebase firebase firebase-admin @payloadcms/db-mongodb
# or
npm install @pamberton/plugin-firebase firebase firebase-admin @payloadcms/db-mongodb
```

---

## 4. Manual Configuration (`payload.config.ts`)

Wrap your database adapter with `withFirebaseDb()` and register `firebasePlugin()` in `payload.config.ts`:

```ts
import { buildConfig } from 'payload'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { firebasePlugin } from '@pamberton/plugin-firebase'
import { withFirebaseDb } from '@pamberton/plugin-firebase/db'
import path from 'path'
import { fileURLToPath } from 'url'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({
  admin: {
    user: 'users',
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  // Automatically resolves SCRAM vs OIDC vs Local Dev connection strings
  // and injects Firestore compatibility options when connecting to firestore.goog
  db: withFirebaseDb(),
  editor: lexicalEditor(),
  collections: [
    {
      slug: 'users',
      auth: true, // Required for Firebase strategy injection & bi-directional sync
      fields: [
        {
          name: 'name',
          type: 'text',
        },
      ],
    },
  ],
  plugins: [
    firebasePlugin({
      allowSSOSignup: true,
      requireEmailVerified: true,
      usersCollectionSlug: 'users',
    }),
  ],
  secret: process.env.PAYLOAD_SECRET,
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
})
```

### 4.1 Database Adapter Configuration (`withFirebaseDb`)

[`withFirebaseDb(adapterOptions?, options?)`](./src/db/withFirebaseDb.ts) wraps `@payloadcms/db-mongodb`'s `mongooseAdapter`. It:
- **Phase Detection**: Automatically resolves `DATABASE_URL_OIDC` (Cloud Run runtime) vs `DATABASE_URL` (Cloud Build SCRAM or local dev).
- **Firestore Compatibility Mode**: Automatically injects `...compatibilityOptions.firestore` when connecting to Firestore endpoints (`*.firestore.goog`, `TOKEN_RESOURCE:FIRESTORE`, or explicit `{ firestore: true }`).
- **Index Safety**: Sets `ensureIndexes: false` and `autoIndex: false` in `connectOptions` to prevent runtime `datastore.indexes.create` IAM permission errors.
- **Serverless Resilience**: Configures connection pooling (`maxPoolSize: 10`, `minPoolSize: 1`), server selection timeouts, and socket keep-alives.

You can also import `compatibilityOptions` directly or provide custom adapter options:

```ts
import { compatibilityOptions, withFirebaseDb } from '@pamberton/plugin-firebase/db'

// Custom adapter overrides with withFirebaseDb:
db: withFirebaseDb({
  // Explicitly force Firestore compatibility if using a custom proxy/IP:
  firestore: true,
  // Custom Mongoose connection options:
  connectOptions: {
    maxPoolSize: 20,
  },
})

// Or using Payload's mongooseAdapter directly with compatibilityOptions:
import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { compatibilityOptions } from '@pamberton/plugin-firebase/db'

export default buildConfig({
  db: mongooseAdapter({
    url: process.env.DATABASE_URL,
    ...compatibilityOptions.firestore,
  }),
})
```

### 4.2 User Collection Resolution & Layout Containers

- **Slug Fallback Hierarchy**: The target user auth collection slug is resolved in priority order:
  1. `options.usersCollectionSlug` (explicitly passed to `firebasePlugin()`)
  2. `process.env.FIREBASE_USERS_COLLECTION_SLUG`
  3. `config.admin.user` (from Payload configuration)
  4. `'users'` (default fallback)
- **Nested Field Detection**: The plugin uses Payload's `flattenTopLevelFields` and `fieldAffectsData` to scan fields across layout containers (such as `row`, `collapsible`, and unnamed `tabs`). If `firebaseUID` or `name` is organized inside a layout structure, it is detected seamlessly without attempting duplicate field injection.

---

## 5. Local Development Setup (Docker MongoDB ReplicaSet + Firebase Auth Emulator)

### 5.1 Local MongoDB Replica Set (`compose.mongodb.yml`)

Because the native Firebase Emulator Suite lacks the MongoDB wire protocol, run a single-node MongoDB 7.0 replica set (`rs0`) via Docker Compose during local development:

```bash
# Start the MongoDB replica set container on port 27017
pnpm docker:db

# Stop the MongoDB container when finished
pnpm docker:down
```

The included [`compose.mongodb.yml`](./compose.mongodb.yml) automatically initializes the `rs0` replica set via its container healthcheck so Payload transactions work out of the box at `mongodb://127.0.0.1:27017/payload`.

### 5.2 Firebase Local Emulator Suite Integration (Auth + UI)

To test authentication locally without contacting live Firebase production endpoints:

1. **Start the Auth Emulator**:
   ```bash
   firebase emulators:start --only auth
   ```
   Or start all configured emulators simultaneously:
   ```bash
   firebase emulators:start
   ```

2. **Accessing the Emulator UI**:
   The Auth emulator binds to port `9099`, and the Firebase Emulator UI web dashboard is available at:
   - **Emulator Web UI**: `http://127.0.0.1:4000`
   - **Auth Users Dashboard**: `http://127.0.0.1:4000/auth`

> [!NOTE]
> The Firebase Auth emulator is intentionally quiet on stdout and **does not log standard HTTP access requests** for successful token exchanges or logins. Incoming logins will not stream terminal logs in the emulator shell, but users are immediately visible in the Emulator UI at `http://127.0.0.1:4000/auth`. If you want verbose terminal logging for every request, start the emulator with `--debug`:
> ```bash
> firebase emulators:start --only auth --debug
> ```

3. **Client & Admin SDK Environment Variables**:
   In your `.env` or `apphosting.emulator.yaml`:
   ```env
   # Server / Admin SDK
   FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
   USE_FIREBASE_EMULATOR=true

   # Client (Browser) SDK
   NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
   ```

---

## 6. GCP & Firebase App Hosting Configuration

Firebase App Hosting automates builds and deployments for Next.js applications onto Cloud Run, while integrating seamlessly with Firebase Authentication, Cloud Secret Manager, and Firestore.

### 6.1 Project Configuration (`firebase.json` & `.firebaserc`)

In a monorepo or subfolder structure (where the Payload Next.js application lives in `/dev` or a dedicated app directory), [`firebase.json`](./firebase.json) configures App Hosting, Authentication providers, and the Local Emulator Suite:

```json
{
  "apphosting": [
    {
      "backendId": "plugin-firebase",
      "rootDir": "/",
      "ignore": [
        "node_modules",
        ".git",
        "firebase-debug.log",
        "firebase-debug.*.log",
        "functions"
      ]
    }
  ],
  "auth": {
    "providers": {
      "anonymous": true,
      "emailPassword": true,
      "googleSignIn": {
        "oAuthBrandDisplayName": "PayloadCMS",
        "supportEmail": "support@example.com"
      }
    }
  },
  "emulators": {
    "apphosting": {
      "port": 5002,
      "rootDirectory": "./",
      "startCommand": "pnpm run dev"
    },
    "auth": {
      "port": 9099
    },
    "ui": {
      "enabled": true
    },
    "singleProjectMode": true
  }
}
```

The [`.firebaserc`](./.firebaserc) file associates the repository with your Google Cloud / Firebase project:

```json
{
  "projects": {
    "default": "your-firebase-project-id"
  }
}
```

### 6.2 App Hosting Production Configuration (`apphosting.yaml`)

Split your database credentials across build and runtime phases so Cloud Build receives the SCRAM credentials and Cloud Run receives the IAM OIDC string:

```yaml
# Settings for Backend (on Cloud Run)
# See https://firebase.google.com/docs/app-hosting/configure#cloud-run
runConfig:
  minInstances: 0

env:
  # 1. SCRAM connection string for Cloud Build static site pre-rendering
  - variable: DATABASE_URL
    value: mongodb://build-user:<PASSWORD>@<INSTANCE>.<REGION>.firestore.goog:443/payload?loadBalanced=true&tls=true&authMechanism=SCRAM-SHA-256&retryWrites=false
    availability:
      - BUILD

  # 2. Keyless IAM OIDC connection string for Cloud Run runtime
  - variable: DATABASE_URL_OIDC
    value: mongodb://<INSTANCE>.<REGION>.firestore.goog:443/payload?loadBalanced=true&tls=true&retryWrites=false&authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:gcp,TOKEN_RESOURCE:FIRESTORE
    availability:
      - RUNTIME

  # Firebase Admin SDK Configuration
  - variable: FIREBASE_PROJECT_ID
    value: your-gcp-project-id
    availability:
      - BUILD
      - RUNTIME

  # Client-side Firebase SDK configuration (accessible by browser)
  - variable: NEXT_PUBLIC_FIREBASE_API_KEY
    value: your-api-key
  - variable: NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
    value: your-project-id.firebaseapp.com
  - variable: NEXT_PUBLIC_FIREBASE_PROJECT_ID
    value: your-project-id
  - variable: NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
    value: your-project-id.firebasestorage.app
  - variable: NEXT_PUBLIC_FIREBASE_APP_ID
    value: your-app-id
  - variable: NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
    value: your-sender-id
```

### 6.3 Local App Hosting Emulator Overrides (`apphosting.emulator.yaml`)

When running the App Hosting local emulator (`firebase emulators:start`), Firebase automatically reads `apphosting.emulator.yaml` to override production values for local testing:

```yaml
env:
  - variable: FIREBASE_PROJECT_ID
    value: your-firebase-project-id
  - variable: NEXT_PUBLIC_FIREBASE_PROJECT_ID
    value: your-firebase-project-id
  - variable: NEXT_PUBLIC_FIREBASE_API_KEY
    value: your-api-key
  - variable: NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
    value: your-firebase-project-id.firebaseapp.com
  - variable: NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
    value: your-firebase-project-id.firebasestorage.app
  - variable: NEXT_PUBLIC_FIREBASE_APP_ID
    value: your-app-id
  - variable: NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
    value: your-sender-id
  - variable: FIREBASE_AUTH_EMULATOR_HOST
    value: 127.0.0.1:9099
  - variable: NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST
    value: 127.0.0.1:9099
  - variable: USE_FIREBASE_EMULATOR
    value: "true"
  - variable: DATABASE_URL
    value: mongodb://127.0.0.1:27017/payload-firebase-dev
  - variable: PAYLOAD_SECRET
    value: dev-secret_key_change_me_in_production
  - variable: FIREBASE_ALLOW_SSO_SIGNUP
    value: "true"
```

---

## 7. Environment Variables Reference

Below is the list of **new and supported environment variables** introduced and inspected by the plugin:

| Variable Name | Phase / Scope | Default | Description & Usage |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL_OIDC` / `DATABASE_URI_OIDC` | **Runtime (Cloud Run)** | — | **Highest priority.** Keyless GCP IAM OIDC connection string (`authMechanism=MONGODB-OIDC`). When present, `getDatabaseUrl()` prioritizes this over `DATABASE_URL` so no passwords are held in runtime containers. |
| `DATABASE_URL_BUILD` | **Build (Cloud Build)** | — | Explicit fallback connection string used for static generation during build phase if `DATABASE_URL` is not scoped to `BUILD`. |
| `DATABASE_URL` / `DATABASE_URI` | **Build / Local Dev** | `mongodb://127.0.0.1:27017/payload` | Standard Payload DB connection string. Used for SCRAM auth in Cloud Build or local MongoDB instances. Localhost detection recognizes `127.0.0.1`, `localhost`, and IPv6 `::1`. |
| `FIREBASE_ALLOW_SSO_SIGNUP` | **Server Runtime** | `false` | When set to `'true'` or `'1'`, automatically creates a new Payload user document when an unrecognized Google SSO user signs in for the first time. |
| `FIREBASE_REQUIRE_EMAIL_VERIFIED` | **Server Runtime** | `true` | Requires `decodedToken.email_verified === true` before linking an existing Payload account by email or auto-provisioning an SSO user with an email address. Set to `'false'` or `'0'` to disable. |
| `FIREBASE_USERS_COLLECTION_SLUG` | **Config / Build** | `users` | Target auth collection slug to attach the Firebase auth strategy, hooks, and endpoints to. |
| `NEXT_PUBLIC_FIREBASE_USERS_COLLECTION_SLUG` | **Client (Browser)** | — | Optional client-side override for the target user collection slug used by `BeforeLogin` SSO component. |
| `FIREBASE_PLUGIN_PACKAGE_NAME` | **Config / Build** | `@pamberton/plugin-firebase` | Package specifier used in Payload importMap for Admin UI components. |
| `FIREBASE_PLUGIN_DISABLED` | **All Phases** | `false` | When set to `'true'` or `'1'`, disables auth strategies, sync hooks, and endpoints while keeping `firebaseUID` schema fields intact. |
| `FIREBASE_PROJECT_ID` | **Server Runtime / Build** | `demo-project` | GCP / Firebase project ID used by the Firebase Admin SDK. |
| `FIREBASE_AUTH_EMULATOR_HOST` | **Local Dev / Test** | — | Host and port for Firebase Auth Emulator (e.g., `127.0.0.1:9099`). |
| `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` | **Local Dev / Client** | — | Directs the client-side Firebase Auth SDK to `127.0.0.1:9099` for local testing in the browser. |
| `USE_FIREBASE_EMULATOR` | **Local Dev** | `false` | When set to `'true'`, automatically binds the Admin and Client SDKs to default emulator ports if not already explicitly set. |
| `CRON_SECRET` | **Runtime** | `CRON_SECRET` | Used by `createCronAccessHandler()` to authorize Cloud Scheduler cron jobs hitting Payload endpoints via `Authorization: Bearer <CRON_SECRET>`. |
| `SERVICE_NAME` | **Runtime** | `payload` | Injected into Cloud Logging metadata via `createGcpLogger()`. Defaults to `SERVICE_NAME`, Cloud Run's standard `K_SERVICE`, or `'payload'`. |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | **Client (Browser)** | — | Firebase Web API key for client-side authentication. |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | **Client (Browser)** | — | Firebase Auth domain for client redirects and popups. |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | **Client (Browser)** | — | Firebase project ID accessible to client code. |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | **Client (Browser)** | — | Firebase Storage bucket for client file uploads. |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | **Client (Browser)** | — | Firebase Web App ID. |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`| **Client (Browser)** | — | Messaging sender ID for Firebase messaging. |

---

## 8. Complete User Authentication Flow Guide

The plugin handles user authentication for both the Payload Admin Panel and custom client applications (Next.js frontend, React, SPA, or mobile apps).

### 8.1 Admin Panel Auth Flow (SSO)

1. When a user navigates to `/admin`, the plugin renders the theme-aware `BeforeLogin` component above the standard login form (supporting both light and dark mode via CSS theme variables).
2. Clicking **"Sign in with Google"** triggers the Firebase Client SDK popup (`signInWithPopup`).
3. Upon Google sign-in, the client gets the Firebase ID Token (`result.user.getIdToken()`).
4. The token is sent to `POST /api/users/firebase-login`.
5. Payload verifies the token with Firebase Admin SDK and resolves the user via `resolveFirebaseUser`:
   - Enforces account lock checks (`isUserLocked`) and rejects locked accounts.
   - Normalizes email addresses (`toLowerCase().trim()`).
   - Prevents account takeover by rejecting email collisions if the existing user already has a different `firebaseUID` (`uid_mismatch`).
6. Triggers collection `beforeLogin` hooks if defined.
7. Manages session lifecycle (`collection.auth.useSessions`):
   - Generates a crypto-secure session ID (`sid`).
   - Appends the session to `user.sessions` while pruning expired sessions.
   - Signs a Payload JWT embedding `sid` and user claims preserved via `getFieldsToSign`.
8. Sets the HTTP-Only cookie via `generatePayloadCookie` (respecting cookie domain, secure, path, and prefix) with CORS headers (`headersWithCors`).
9. Triggers collection `afterLogin` hooks and redirects the browser window to `/admin` (or a safe relative `?redirect=` path).

---

### 8.2 Custom Web / App Auth Flow (Client Application)

To authenticate users in your custom web or mobile application:

#### Step 1: User Sign-In on Client Side (Firebase Auth SDK)

```ts
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithPopup, GoogleAuthProvider } from 'firebase/auth'

const app = initializeApp({
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
})

const auth = getAuth(app)
const provider = new GoogleAuthProvider()

// Trigger sign-in
const credential = await signInWithPopup(auth, provider)
const idToken = await credential.user.getIdToken()
```

#### Step 2: Session Exchange with Payload API

Exchange the Firebase ID token for a Payload session token and cookie by posting to `/api/${usersCollectionSlug}/firebase-login`:

```ts
const response = await fetch('/api/users/firebase-login', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ idToken }),
})

const data = await response.json()
if (data.success) {
  console.log('Successfully authenticated with Payload:', data.user)
  // data.token contains the signed Payload JWT (with sid if sessions are enabled)
}
```

#### Step 3: Making Authenticated Requests to Payload API

You can make authenticated requests to Payload in two ways:

**Option A: Automatic Session Cookie (Recommended for Browsers)**
```ts
const res = await fetch('/api/posts', {
  credentials: 'include',
})
```
When authenticating via Payload JWT / cookie:
- The strategy validates that `decodedPayload.sid` exists in `user.sessions` and is not expired (when `useSessions` is active).
- Attaches `_sid` to `req.user`.
- Checks account lock status (`isUserLocked(user.lockUntil)`).
- Validates `user._verified` if email verification is enabled on the collection.

**Option B: Direct Firebase ID Token in Authorization Header (Recommended for Mobile/APIs)**
```ts
const idToken = await auth.currentUser?.getIdToken()

const res = await fetch('/api/posts', {
  headers: {
    Authorization: `Bearer ${idToken}`,
  },
})
```
When authenticating via Firebase ID token, the token is verified in real-time with Firebase Admin SDK, resolving the corresponding Payload user.

---

## 9. Bi-Directional User Lifecycle Synchronization

The plugin registers collection hooks on your target user collection (`syncWithFirebase.ts`):

- **Creation (`beforeUserChange`)**: When a user is created in Payload, the plugin checks if a corresponding Firebase Auth user exists. If not, it creates a new user in Firebase Auth and attaches `firebaseUID`. Emails are normalized to lowercase.
- **Updates (`beforeUserChange`)**: Changing `email`, `password`, or `name` in Payload automatically updates the corresponding Firebase Auth profile via Firebase Admin SDK (`updateUser`). Setting `name` to empty string or `null` explicitly clears `displayName` in Firebase Auth.
- **Deletion (`afterUserDelete`)**: Deleting a user in Payload deletes the user from Firebase Auth via `deleteUser(firebaseUID)`.
- **Sync Bypass**: You can bypass syncing to Firebase Auth during batch operations or migrations by setting `req.context.skipFirebaseSync = true` or `context.skipFirebaseSync = true`.

---

## 10. Configuration & Type Reference

### 10.1 `FirebasePluginConfig`

Passed into [`firebasePlugin(options)`](./src/index.ts):

```ts
export interface FirebasePluginConfig {
  /**
   * Set to true to allow user registration via SSO when logging in with a new email/firebaseUID.
   * Defaults to false.
   */
  allowSSOSignup?: boolean

  /**
   * Set to true to disable plugin hooks and auth strategies while preserving schema.
   * Defaults to false.
   */
  disabled?: boolean

  /**
   * Package specifier used in Payload importMap.
   * Defaults to '@pamberton/plugin-firebase'.
   */
  packageName?: string

  /**
   * Require Firebase ID token email_verified claim to be true before linking accounts by email or auto-provisioning SSO users.
   * Defaults to true.
   */
  requireEmailVerified?: boolean

  /**
   * The slug of the collection representing users.
   * Defaults to 'users' or process.env.FIREBASE_USERS_COLLECTION_SLUG or config.admin.user.
   */
  usersCollectionSlug?: string
}
```

### 10.2 `FirebaseDbOptions`

Passed into [`withFirebaseDb(adapterOptions, options)`](./src/db/withFirebaseDb.ts):

```ts
export interface FirebaseDbOptions {
  /**
   * Additional Mongoose connection options (e.g. timeouts, pool sizes, ssl).
   */
  connectOptions?: Record<string, unknown>

  /**
   * Fallback connection URL when no environment variables are set.
   * Defaults to 'mongodb://127.0.0.1:27017/payload'.
   */
  defaultUrl?: string

  /**
   * Explicitly enable or disable Firestore compatibility options.
   * By default, auto-detected if the resolved database URL contains 'firestore'.
   */
  firestore?: boolean

  /**
   * Explicit database connection URL override.
   */
  url?: false | string

  [key: string]: unknown
}
```

### 10.3 Security & Helper Types

```ts
/**
 * Result returned by resolveFirebaseUser
 */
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

---

## 11. Subpath Exports Summary

| Subpath | Resolved File | Description |
| --- | --- | --- |
| `@pamberton/plugin-firebase` | `dist/index.js` | Main plugin config (`firebasePlugin`), auth strategies, custom claims RBAC, App Check verification, jobs, functions, Remote Config, FCM, Firestore, DB helpers, and logging exports (without requiring optional DB/storage/sharp peers at import time) |
| `@pamberton/plugin-firebase/client` | `dist/exports/client.js` | Client components (`BeforeLogin` multi-provider popup/redirect SSO with App Check support), `auth`, `firebaseApp`, `refreshFirebaseIdToken`, and browser App Check (`initFirebaseAppCheck`, `getAppCheckTokenHeader`) |
| `@pamberton/plugin-firebase/rsc` | `dist/exports/rsc.js` | React Server Components entry point |
| `@pamberton/plugin-firebase/types` | `dist/exports/types.js` | TypeScript type declarations across all plugin modules |
| `@pamberton/plugin-firebase/db` | `dist/db/index.js` | `withFirebaseDb()`, `assertFirestoreCompatibleQuery()`, `compatibilityOptions`, `getDatabaseUrl()`, and `getDatabasePhase()` |
| `@pamberton/plugin-firebase/db/mongodb` | `dist/db/withFirebaseDb.js` | `withFirebaseDb()` MongoDB / Firestore Enterprise adapter wrapper |
| `@pamberton/plugin-firebase/db/postgres` | `dist/db/withFirebasePostgresDb.js` | `withFirebasePostgresDb()` and `getPostgresConnectionConfig()` (Cloud SQL Unix socket + SQL Connect DDL guard) |
| `@pamberton/plugin-firebase/storage` | `dist/storage/index.js` | `@payloadcms/plugin-cloud-storage` adapter (`firebaseStorage`, `createFirebaseStorageAdapter`, `getSignedUploadUrl`) with private signed-URL token guards |
| `@pamberton/plugin-firebase/app-check` | `dist/app-check/index.js` | Server-only (`Node.js` runtime) `verifyAppCheckToken` (with `consume: true` replay protection), `withAppCheck`, and `createAppCheckMiddleware` |
| `@pamberton/plugin-firebase/app-check/client` | `dist/app-check/client.js` | Browser-only App Check helpers (`initFirebaseAppCheck`, `getAppCheckTokenHeader`) |
| `@pamberton/plugin-firebase/apphosting` | `dist/apphosting/index.js` | `withFirebaseAppHosting()` Next.js wrapper (including `FIREBASE_APP_HOSTING=1` build optimizations), `pruneAppHostingBuild()`, `loadAppHostingEnv()`, `parseAppHostingYaml()`, `defineAppHostingConfig()`, `generateAppHostingYaml()`, and `resolveFirebaseEnv()` |
| `@pamberton/plugin-firebase/jobs` | `dist/jobs/index.js` | `withFirebaseJobs` (disables `autoRun` on Cloud Run/serverless), fail-closed Google OIDC `createCloudSchedulerAccessHandler` (requires `audience`/`allowedServiceAccounts`), and Cloud Tasks dispatch (`enqueueFirebaseTask`, `createCloudTaskPayloadTask`) |
| `@pamberton/plugin-firebase/functions` | `dist/functions/index.js` | Gen 2 `onObjectFinalized` kits (`createImageResizeProcessor` with lazy `sharp`, `createMediaModerationProcessor` / `createCloudVisionModerator`) & HMAC-signed `createMediaCallbackEndpoint` |
| `@pamberton/plugin-firebase/remote-config` | `dist/remote-config/index.js` | Global `afterChange` `createRemoteConfigGlobalHook` (`templateType: 'client' \| 'server'`) and single-flight TTL-cached `createRemoteConfigServerCache` (`templateType: 'server' \| 'client'`) |
| `@pamberton/plugin-firebase/messaging` | `dist/messaging/index.js` | FCM 500-token chunked `sendMulticastChunked`, topic helpers, owner-scoped `createDeviceTokensCollection`, and `createSendPushNotificationTask` with invalid-token purging |
| `@pamberton/plugin-firebase/firestore` | `dist/firestore/index.js` | Firestore CQRS `createFirestoreProjectionHooks` (`publishedOnly` draft cleanup) and <=2,048-dim Vector RAG (`createVectorSyncHooks`, `queryNearestVectors`) |
| `@pamberton/plugin-firebase/logging` | `dist/logging/index.js` | GCP Cloud Logging (`createGcpLogger`) & `CRON_SECRET` handler (`createCronAccessHandler`) |

> [!NOTE]
> **Transactional Email**: Firebase's `firestore-send-email` extension sunsets on March 31, 2027. Use a direct REST or SMTP Payload email adapter such as `@payloadcms/email-resend` or `@payloadcms/email-nodemailer` rather than a Firestore-queued email adapter.

---

## 12. Testing & Development

### 12.1 CLI Commands Summary

| Command | Purpose |
| :--- | :--- |
| `pnpm docker:db` | Starts the local MongoDB 7.0 replica set (`rs0`) container on port `27017` via `compose.mongodb.yml`. |
| `pnpm docker:down` | Stops the local MongoDB replica set container. |
| `pnpm dev` | Starts the Next.js development server for `/dev`. |
| `firebase emulators:start --only auth` | Starts the Firebase Auth Emulator on port `9099` with Web UI on port `4000`. |
| `firebase emulators:start --only auth --debug` | Starts Firebase Auth Emulator with verbose terminal request logs. |
| `firebase emulators:start` | Launches the full Firebase Emulator Suite (App Hosting on `5002`, Auth on `9099`, UI on `4000`). |
| `pnpm build` | Compiles both the plugin library (`dist/`) and the development harness Next.js application (`dev/.next`). |
| `pnpm build:lib` | Compiles the plugin TypeScript codebase to `dist/`. |
| `pnpm build:app` | Builds the Next.js development harness application in `dev/`. |
| `pnpm test` | Runs the unit test suite via Vitest (`src/__tests__`). |
| `pnpm test:int` | Runs the Payload integration test suite (`dev/int.spec.ts`). |
| `pnpm test:e2e` | Runs the Playwright end-to-end test suite (`dev/e2e.spec.ts`). |
| `pnpm lint` | Lints the codebase using ESLint. |

### 12.2 Recommended Local Development Workflow

To develop and test authentication locally without communicating with live Firebase production servers:

1. **Start Local MongoDB Replica Set**
   ```bash
   pnpm docker:db
   ```

2. **Terminal 1: Start the Firebase Auth Emulator**
   ```bash
   firebase emulators:start --only auth
   ```
   - Auth Emulator listens on `127.0.0.1:9099`.
   - Web UI is accessible at `http://127.0.0.1:4000` (Auth dashboard at `http://127.0.0.1:4000/auth`).

3. **Terminal 2: Start the Payload CMS Next.js Application**
   ```bash
   pnpm dev
   ```
   - Next.js is accessible at `http://localhost:3000` (Admin panel at `http://localhost:3000/admin`).

4. **Verifying User Sign-In & Accounts**
   - Click "Sign in with Google" or create an account in Payload.
   - Verify that the user document appears in Payload Admin (`/admin/collections/users`).
   - Verify that the matching user account appears in the Firebase Emulator UI (`http://127.0.0.1:4000/auth`).

5. **Port Cleanup (Troubleshooting)**
   If a background Node or emulator process does not terminate cleanly and locks ports:
   ```bash
   pnpm kill:emulators
   ```

---

## 13. License

MIT

