# Package Overview: `@pamberton/plugin-firebase`

The `@pamberton/plugin-firebase` package provides native, enterprise-grade integration between **Payload 3.0 CMS** and **Google Firebase / GCP Infrastructure**. It bridges Firebase Authentication (including Google SSO and identity synchronization) and Firebase App Hosting / GCP Cloud Run database configurations (supporting dual SCRAM and IAM OIDC MongoDB connection phases).

---

## Key Features & Capabilities

- **Firebase Authentication Strategy**: Custom Payload 3.0 authentication strategy ([`createFirebaseStrategy`](../src/auth/firebaseStrategy.ts)) validating Firebase ID Tokens with fallbacks to standard Payload JWTs, session ID verification (`sid` / `_sid`), account locking (`isUserLocked`), and email verification checks.
- **Bi-Directional User Synchronization**: Automatic account creation, update, and deletion sync between Payload database records and Firebase Auth via collection hooks ([`beforeUserChange`](../src/collections/Users/hooks/syncWithFirebase.ts) and [`afterUserDelete`](../src/collections/Users/hooks/syncWithFirebase.ts)), with sync bypass flags.
- **SSO Authentication Endpoint & Admin UI**: Dedicated `/firebase-login` REST handler ([`firebaseLoginEndpoint`](../src/endpoints/firebaseLogin.ts)) managing native Payload 3.x sessions (`useSessions`), and theme-aware (light/dark mode) Google SSO login button component for Payload Admin UI ([`BeforeLogin`](../src/components/BeforeLogin.tsx)).
- **Identity Security**: Strict verified email fallback with `uid_mismatch` account takeover protection and email normalization.
- **Firebase App Hosting / Cloud Run DB Utilities**: Environment phase detection ([`getDatabasePhase`](../src/db/helpers.ts)) and database connection wrapper ([`withFirebaseDb`](../src/db/withFirebaseDb.ts)) supporting `MONGODB-OIDC` at runtime and `SCRAM` during Cloud Build.

---

## Package Architecture & Entry Points

The package is structured around specialized entry points configured in [`package.json`](../package.json):

```
.
├── src/
│   ├── index.ts                      # Main plugin export & schema enhancer
│   ├── auth/
│   │   ├── firebaseStrategy.ts       # Firebase ID Token + Payload JWT verification strategy
│   │   └── resolveFirebaseUser.ts    # Shared user lookup, email linking & SSO provisioning
│   ├── collections/
│   │   └── Users/
│   │       └── hooks/
│   │           └── syncWithFirebase.ts# User create/update/delete sync hooks
│   ├── components/
│   │   └── BeforeLogin.tsx           # Client Google SSO Login button component
│   ├── db/
│   │   ├── index.ts                  # Database module exports
│   │   ├── helpers.ts                # Database URL & phase detection utilities
│   │   └── withFirebaseDb.ts         # Mongoose adapter wrapper with Firestore options
│   ├── endpoints/
│   │   └── firebaseLogin.ts          # Custom REST login handler (/api/users/firebase-login)
│   ├── exports/
│   │   ├── client.ts                 # Export bundle for Next.js Client Components
│   │   ├── rsc.ts                    # Export bundle for React Server Components
│   │   └── types.ts                  # TypeScript type declarations
│   ├── lib/
│   │   ├── firebase-admin.ts         # Firebase Admin SDK initialization
│   │   └── firebase-client.ts        # Firebase Web Client SDK & Auth setup
│   └── logging/
│       └── index.ts                  # Pino GCP Cloud Logging & cron access handlers
├── compose.mongodb.yml               # Local MongoDB 7.0 ReplicaSet container config
├── dev/                              # Sanitized Payload installation for testing
└── docs/                             # In-depth architectural & integration documentation
```

---

## Module Export Reference

| Package Subpath Export | Target File | Core Exports |
| --- | --- | --- |
| `@pamberton/plugin-firebase` | [`src/index.ts`](../src/index.ts) | [`firebasePlugin`](../src/index.ts), [`firebase`](../src/index.ts), auth strategies, custom claims, App Check, storage, jobs, functions, Remote Config, FCM, Firestore, DB, and logging exports |
| `@pamberton/plugin-firebase/client` | [`src/exports/client.ts`](../src/exports/client.ts) | [`BeforeLogin`](../src/components/BeforeLogin.tsx), [`auth`](../src/lib/firebase-client.ts), [`firebaseApp`](../src/lib/firebase-client.ts), [`googleProvider`](../src/lib/firebase-client.ts), [`refreshFirebaseIdToken`](../src/lib/firebase-client.ts), [`initFirebaseAppCheck`](../src/app-check/client.ts), [`getAppCheckTokenHeader`](../src/app-check/client.ts) |
| `@pamberton/plugin-firebase/rsc` | [`src/exports/rsc.ts`](../src/exports/rsc.ts) | React Server Components entry point |
| `@pamberton/plugin-firebase/types` | [`src/exports/types.ts`](../src/exports/types.ts) | TypeScript type declarations for all plugin modules |
| `@pamberton/plugin-firebase/db` | [`src/db/index.ts`](../src/db/index.ts) | [`withFirebaseDb`](../src/db/withFirebaseDb.ts), [`assertFirestoreCompatibleQuery`](../src/db/firestoreGuard.ts), [`getDatabaseUrl`](../src/db/helpers.ts), [`getDatabasePhase`](../src/db/helpers.ts), `compatibilityOptions` |
| `@pamberton/plugin-firebase/db/mongodb` | [`src/db/withFirebaseDb.ts`](../src/db/withFirebaseDb.ts) | [`withFirebaseDb`](../src/db/withFirebaseDb.ts), [`assertFirestoreCompatibleQuery`](../src/db/firestoreGuard.ts) |
| `@pamberton/plugin-firebase/db/postgres` | [`src/db/withFirebasePostgresDb.ts`](../src/db/withFirebasePostgresDb.ts) | [`withFirebasePostgresDb`](../src/db/withFirebasePostgresDb.ts), [`getPostgresConnectionConfig`](../src/db/withFirebasePostgresDb.ts) |
| `@pamberton/plugin-firebase/storage` | [`src/storage/index.ts`](../src/storage/index.ts) | [`firebaseStorage`](../src/storage/firebaseStorageAdapter.ts), [`createFirebaseStorageAdapter`](../src/storage/firebaseStorageAdapter.ts), [`getSignedUploadUrl`](../src/storage/firebaseStorageAdapter.ts) |
| `@pamberton/plugin-firebase/app-check` | [`src/app-check/index.ts`](../src/app-check/index.ts) | Server-only (`Node.js`): [`verifyAppCheckToken`](../src/app-check/verifyAppCheck.ts), [`withAppCheck`](../src/app-check/verifyAppCheck.ts), [`createAppCheckMiddleware`](../src/app-check/verifyAppCheck.ts) |
| `@pamberton/plugin-firebase/app-check/client` | [`src/app-check/client.ts`](../src/app-check/client.ts) | Browser-only: [`initFirebaseAppCheck`](../src/app-check/client.ts), [`getAppCheckTokenHeader`](../src/app-check/client.ts) |
| `@pamberton/plugin-firebase/apphosting` | [`src/apphosting/index.ts`](../src/apphosting/index.ts) | [`withFirebaseAppHosting`](../src/apphosting/next.ts), [`loadAppHostingEnv`](../src/apphosting/env.ts), [`defineAppHostingConfig`](../src/apphosting/config.ts), [`generateAppHostingYaml`](../src/apphosting/config.ts), [`resolveFirebaseEnv`](../src/apphosting/webappConfig.ts) |
| `@pamberton/plugin-firebase/jobs` | [`src/jobs/index.ts`](../src/jobs/index.ts) | [`withFirebaseJobs`](../src/jobs/withFirebaseJobs.ts), [`createCloudSchedulerAccessHandler`](../src/jobs/oidcAccess.ts), [`enqueueFirebaseTask`](../src/jobs/cloudTasks.ts), [`createCloudTaskPayloadTask`](../src/jobs/cloudTasks.ts) |
| `@pamberton/plugin-firebase/functions` | [`src/functions/index.ts`](../src/functions/index.ts) | [`createImageResizeProcessor`](../src/functions/imageResize.ts), [`createMediaModerationProcessor`](../src/functions/moderation.ts), [`createCloudVisionModerator`](../src/functions/moderation.ts), [`createMediaCallbackEndpoint`](../src/functions/webhook.ts), [`createUploadProcessingHook`](../src/functions/webhook.ts) |
| `@pamberton/plugin-firebase/remote-config` | [`src/remote-config/index.ts`](../src/remote-config/index.ts) | [`createRemoteConfigGlobalHook`](../src/remote-config/syncGlobal.ts), [`createRemoteConfigServerCache`](../src/remote-config/serverCache.ts), [`toRemoteConfigParameterValue`](../src/remote-config/syncGlobal.ts) |
| `@pamberton/plugin-firebase/messaging` | [`src/messaging/index.ts`](../src/messaging/index.ts) | [`sendMulticastChunked`](../src/messaging/sendPush.ts), [`sendTopicNotification`](../src/messaging/sendPush.ts), [`createDeviceTokensCollection`](../src/messaging/collections.ts), [`createSendPushNotificationTask`](../src/messaging/task.ts) |
| `@pamberton/plugin-firebase/firestore` | [`src/firestore/index.ts`](../src/firestore/index.ts) | [`createFirestoreProjectionHooks`](../src/firestore/projection.ts), [`createVectorSyncHooks`](../src/firestore/vectorRag.ts), [`queryNearestVectors`](../src/firestore/vectorRag.ts), [`validateEmbeddingDimensions`](../src/firestore/vectorRag.ts) |
| `@pamberton/plugin-firebase/logging` | [`src/logging/index.ts`](../src/logging/index.ts) | [`createGcpLogger`](../src/logging/index.ts), [`createCronAccessHandler`](../src/logging/index.ts) |

---

## Detailed Documentation Directory Map

For in-depth explanations and implementation details, refer to the following documents in [`/docs/`](./):

1. **[Authentication & User Synchronization](./authentication.md)**
   - Details [`createFirebaseStrategy`](../src/auth/firebaseStrategy.ts), [`resolveFirebaseUser`](../src/auth/resolveFirebaseUser.ts), identity mapping via `firebaseUID`, user lifecycle sync hooks ([`beforeUserChange`](../src/collections/Users/hooks/syncWithFirebase.ts)), and `/firebase-login` endpoint logic.
2. **[Database Configuration & Hosting Phases](./database.md)**
   - Explains dual-phase database configuration (`RUNTIME`, `BUILD`, `LOCAL_DEV`), [`withFirebaseDb`](../src/db/withFirebaseDb.ts), GCP IAM `MONGODB-OIDC` vs `SCRAM-SHA-256`, and Firestore compatibility modes.
3. **[Configuration & Environment Variables Reference](./configuration-reference.md)**
   - Comprehensive reference of all programmatic plugin options ([`FirebasePluginConfig`](../src/index.ts)) and environment variables.
4. **[Clean-Slate Deployment Audit & Troubleshooting](./deployment-audit.md)**
   - Complete record of clean-slate GCP/Firebase provisioning, live 10-feature parity verification, and real-world errors & resolutions.
