# Clean-Slate Deployment Audit & Troubleshooting Report

This document records the clean-slate GCP/Firebase provisioning, deployment, live feature-parity verification, and all real-world errors + resolutions encountered while bringing a full-stack Payload CMS 3.x + `@pamberton/plugin-firebase` deployment up to parity.

---

## 1. Live Parity Verification Matrix

All non-sunset capabilities from the feature matrix were verified against a live Firebase App Hosting + Gen 2 Cloud Functions deployment in `asia-southeast1`:

| Feature | Verification Result | Key Runtime Evidence |
| :--- | :--- | :--- |
| **App Hosting Env Passing & Dual-Phase DB** | Passed | `GET /api/health` returned `dbPhase: "RUNTIME"` (`MONGODB-OIDC`), `storageBucket`, and `FIREBASE_WEBAPP_CONFIG` auto-injection. |
| **User Auth, Bi-Directional Sync & Custom Claims RBAC** | Passed | Creating/updating/deleting Payload users mirrored to Firebase Auth, synced `role` custom claims (`admin` -> `viewer`), and deleted the Firebase Auth user. |
| **Private Cloud Storage + Gen 2 Resize, Cloud Vision Moderation & HMAC Webhook** | Passed | Uploaded PNG to private UBLA bucket (no `firebaseStorageDownloadTokens`), verified `onMediaUploaded` (`onObjectFinalized`) generated 2 `.webp` variants + Cloud Vision SafeSearch (`approved`) and posted HMAC-signed callback (`POST /api/firebase/media-callback` -> `200`). |
| **Firebase App Check Enforcement** | Passed | Requests without `X-Firebase-AppCheck` or with invalid tokens returned `401` (`missing_token` / `invalid_token`). |
| **Scheduled Jobs (Cloud Scheduler OIDC) & Cloud Tasks (`onTaskDispatched`)** | Passed | Unauthenticated `/api/payload-jobs/run` and `/api/payload-jobs/handle-schedules` returned `401`; Cloud Scheduler OIDC returned `200`; `dispatch-heavy-job` enqueued via Cloud Tasks and executed `processHeavyJob` Gen 2 function. |
| **Remote Config Global Sync & Server Cache** | Passed | Updating `site-settings` Global published to Firebase Remote Config server namespace and served cached values via `createRemoteConfigServerCache` (`cacheStats.hits >= 1`). |
| **Push Notifications (FCM `device-tokens` + Invalid Token Purge)** | Passed | Running `firebase-send-push` against an unregistered FCM token detected `messaging/registration-token-not-registered` and deactivated the token (`active: false`). |
| **Firestore CQRS Projection & Vector RAG Search** | Passed | Publishing a post mirrored it to Firestore `(default)` `posts` and `posts_vectors`, `/api/vector-search` returned k-NN matches with distance, and reverting to `draft` deleted both Firestore docs (`publishedOnly: true`). |
| **GCP Cloud Logging** | Passed | Structured JSON logs recorded in Cloud Logging with `serviceContext` metadata. |

---

## 2. Errors Encountered & Resolutions

### 1. Firestore Database ID Reuse Cooldown (`FAILED_PRECONDITION`)
- **Symptom**: Recreating a deleted Firestore database with the same ID (`payload`) immediately after deletion failed:
  `FAILED_PRECONDITION: Database ID 'payload' is not available in project '<PROJECT_ID>'. Please retry in 237 seconds.`
- **Root Cause**: GCP Firestore enforces a ~300-second cooldown before a deleted database ID can be reused.
- **Resolution**: Wait 5 minutes after deletion before reusing the same database ID, or provision with a new ID (e.g. `payload-db`).

### 2. `.firebaserc` / `.firebasestorage.app` Bucket Creation via `gcloud` (`HTTPError 403`)
- **Symptom**: Running `gcloud storage buckets create gs://<PROJECT_ID>.firebasestorage.app` failed with:
  `HTTPError 403: Another user owns the domain <PROJECT_ID>.firebasestorage.app or a parent domain.`
- **Root Cause**: The `*.firebasestorage.app` bucket namespace is managed by Firebase Storage (`firebasestorage.googleapis.com`), not generic `gcloud storage buckets create`.
- **Resolution**: Provision the default Firebase Storage bucket via Firebase Console or the Firebase Storage REST API (`POST https://firebasestorage.googleapis.com/v1beta/projects/<PROJECT_ID>/defaultBucket`), then enable Uniform Bucket-Level Access (`gcloud storage buckets update gs://<BUCKET> --uniform-bucket-level-access`).

### 3. Firestore Enterprise `user-creds` Aborted & Missing IAM Binding
- **Symptom**: Running `gcloud firestore user-creds create` immediately after creating the Enterprise database failed with `ABORTED`, and once created, CLI-created credentials did not automatically hold `roles/datastore.user` (unlike Console-created credentials).
- **Root Cause**: Newly created Enterprise databases take a few seconds to settle before `user-creds create` succeeds, and CLI `user-creds` requires an explicit IAM binding on `principal://firestore.googleapis.com/projects/<PROJECT_NUMBER>/name/databases/<DB_ID>/userCreds/<USER_ID>`.
- **Resolution**: Retry `gcloud firestore user-creds create` a few seconds after DB creation, and bind `roles/datastore.user` scoped to `resource.name == "projects/<PROJECT_ID>/databases/<DB_ID>"` for the `userCreds` principal.

### 4. Cloud Functions `.env` Reserved Keys & Duplicate `[DEFAULT]` Firebase App
- **Symptom**:
  1. `firebase deploy --only functions` rejected `.env` keys `FIREBASE_MEDIA_WEBHOOK_SECRET` and `FUNCTION_REGION` with: `Key ... starts with a reserved prefix` / `is reserved for internal use`.
  2. Importing `@pamberton/plugin-firebase/functions` before an unguarded `initializeApp()` threw `FirebaseAppError: A Firebase app named "[DEFAULT]" already exists with a different configuration` (`app/invalid-app-options`).
- **Root Cause**:
  1. Firebase Functions forbids `.env` keys prefixed with `FIREBASE_`, `X_GOOGLE_`, `EXT_`, `KIT_`, and internal keys like `FUNCTION_REGION`.
  2. `@pamberton/plugin-firebase` initializes `[DEFAULT]` on import using `resolveFirebaseEnv()`, so a subsequent unguarded `initializeApp()` with empty args collides.
- **Resolution**:
  1. Use `MEDIA_WEBHOOK_SECRET` and `DEPLOY_REGION` in `functions/.env` (or `defineSecret` from `firebase-functions/params`).
  2. Guard `initializeApp()` in Cloud Functions entrypoints with `if (!getApps().length) { initializeApp() }`.

### 5. Cloud Functions Gen 2 First-Time Eventarc & Pub/Sub Service Agent IAM
- **Symptom**:
  1. `firebase deploy --only functions` failed IAM verification for `service-<PROJECT_NUMBER>@gs-project-accounts.iam.gserviceaccount.com` (`roles/pubsub.publisher`) and `service-<PROJECT_NUMBER>@gcp-sa-pubsub.iam.gserviceaccount.com` (`roles/iam.serviceAccountTokenCreator`).
  2. First-time GCS `onObjectFinalized` deployment failed with `HTTP 400: Permission denied while using the Eventarc Service Agent`.
- **Root Cause**: In clean-slate projects, Storage/PubSub/Eventarc service identities are not materialized until created or first used, and Eventarc IAM takes ~60 seconds to propagate.
- **Resolution**: Materialize service identities (`gcloud beta services identity create --service=storage.googleapis.com` and `eventarc.googleapis.com`), grant `roles/pubsub.publisher` (Storage agent), `roles/iam.serviceAccountTokenCreator` (PubSub agent), `roles/run.invoker` + `roles/eventarc.eventReceiver` (default compute SA), and retry after ~60 seconds.

### 6. Cloud Functions Gen 2 Buildpack Failure (`USER_BUILD_STEP` / `scripts.build`)
- **Symptom**: Gen 2 function Cloud Build step 2 failed in ~1 second with no build logs written.
- **Root Cause**: The default compute SA (`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`) used by Gen 2 Cloud Build lacked `roles/cloudbuild.builds.builder`, `roles/artifactregistry.writer`, and `roles/logging.logWriter`. Additionally, GCP Node.js buildpacks run `npm run build` (`tsc`) during `--omit=dev` builds when `scripts.build` is defined without `"gcp-build": ""`.
- **Resolution**: Grant `roles/cloudbuild.builds.builder`, `roles/artifactregistry.writer`, and `roles/logging.logWriter` to `<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`, and add `"gcp-build": ""` in `functions/package.json` (since `firebase.json` `predeploy` compiles TypeScript before upload).

### 7. Cloud Tasks `enqueueFirebaseTask` Requires `iam.serviceAccounts.actAs` & Qualified Region Path
- **Symptom**:
  1. `firebase-admin/functions` `taskQueue('processHeavyJob')` defaulted to `us-central1` unless qualified as `locations/<REGION>/functions/<NAME>`.
  2. Enqueueing from Cloud Run failed with: `The principal ... lacks IAM permission "iam.serviceAccounts.actAs" for the resource "<COMPUTE_SA>"`.
- **Root Cause**: `firebase-admin/functions` attaches an OIDC token using the compute service account when creating Cloud Tasks, which requires `roles/iam.serviceAccountUser` (`actAs`) plus `roles/cloudtasks.enqueuer` and `roles/run.invoker`.
- **Resolution**: Set `FIREBASE_CLOUD_TASK_QUEUE=locations/<REGION>/functions/<FUNCTION_NAME>` for non-`us-central1` regions and grant `roles/iam.serviceAccountUser`, `roles/cloudtasks.enqueuer`, and `roles/run.invoker` to the App Hosting compute service account.

### 8. Firebase Remote Config Server Template Publish URL (`PUT` 404 Fixed in Plugin)
- **Symptom**: `createRemoteConfigGlobalHook({ templateType: 'server' })` logged `Failed to publish server Remote Config template (status 404)`.
- **Root Cause**: Google's `firebaseremoteconfig.googleapis.com` v1 API serves `GET` on `/namespaces/firebase-server/serverRemoteConfig`, whereas template read/publish (`GET` and `PUT` with `If-Match`) uses `/namespaces/firebase-server/remoteConfig`.
- **Resolution**: Updated `src/remote-config/syncGlobal.ts` to read and `PUT` server templates at `/v1/projects/{projectId}/namespaces/firebase-server/remoteConfig`.

### 9. Turbopack Client Bundle Panic (`node:fs` in `firebase-client.ts`)
- **Symptom**: `next build` (Next.js 16 Turbopack) panicked with `the chunking context (unknown) does not support external modules (request: node:fs)`.
- **Root Cause**: `firebase-client.ts` imported `apphosting/env.ts`, which imported `node:fs` at the top level for YAML file loading.
- **Resolution**: Split browser-safe `FIREBASE_WEBAPP_CONFIG` / `FIREBASE_CONFIG` JSON parsers into `src/apphosting/webappConfig.ts` (zero Node.js built-ins) and imported only that in `src/lib/firebase-client.ts`.
