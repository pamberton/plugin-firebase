# Troubleshooting Reference

Real-world errors encountered during clean-slate GCP/Firebase provisioning and live parity testing, along with verified fixes:

## 1. `FAILED_PRECONDITION: Database ID '<id>' is not available ... Please retry in N seconds`
- **Cause**: Deleting a Firestore database triggers a ~300-second cooldown before that database ID can be reused.
- **Fix**: Wait 5 minutes before recreating the database with the same ID, or provision under a new ID.

## 2. `HTTPError 403: Another user owns the domain <project>.firebasestorage.app`
- **Cause**: `gcloud storage buckets create` cannot create `.firebasestorage.app` buckets directly because the domain is managed by Firebase Storage (`firebasestorage.googleapis.com`).
- **Fix**: Provision the default bucket via Firebase Console or `POST https://firebasestorage.googleapis.com/v1beta/projects/<PROJECT_ID>/defaultBucket`, then enable UBLA (`gcloud storage buckets update gs://<BUCKET> --uniform-bucket-level-access`).

## 3. `gcloud firestore user-creds create` fails with `ABORTED` or SCRAM auth fails
- **Cause**: Newly created Firestore Enterprise databases need a few seconds before `user-creds create` succeeds, and CLI-created `user-creds` do not automatically receive `roles/datastore.user`.
- **Fix**: Retry `user-creds create` after a short wait and explicitly bind `roles/datastore.user` for `principal://firestore.googleapis.com/projects/<PROJECT_NUMBER>/name/databases/<DB_ID>/userCreds/<USER_ID>` scoped to that database.

## 4. `datastore.indexes.create` Permission Error on Cloud Run Runtime
- **Cause**: Mongoose attempted `ensureIndexes` / `autoIndex` against Firestore Enterprise, which forbids runtime DDL by design.
- **Fix**: Always use `withFirebaseDb()`, which forces `ensureIndexes: false`, `autoIndex: false`, and `compatibilityOptions.firestore`. Create any custom composite indexes out-of-band.

## 5. Cloud Functions `.env` Reserved Keys & Duplicate `[DEFAULT]` App Error
- **Cause**:
  - Firebase Functions forbids `.env` keys starting with `FIREBASE_`, `X_GOOGLE_`, `EXT_`, `KIT_`, and `FUNCTION_REGION`.
  - Importing `@pamberton/plugin-firebase/functions` initializes `[DEFAULT]`, so an unguarded top-level `initializeApp()` throws `app/invalid-app-options`.
- **Fix**: Name function `.env` variables `MEDIA_WEBHOOK_SECRET` / `DEPLOY_REGION` (or use `defineSecret`) and guard `if (!getApps().length) { initializeApp() }`.

## 6. Cloud Functions Gen 2 First-Time Eventarc & Buildpack Failures
- **Cause**:
  - Storage/PubSub/Eventarc service identities may not exist yet or need ~60s for IAM propagation (`Invalid resource state ... Eventarc Service Agent`).
  - Default compute SA (`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`) needs `roles/cloudbuild.builds.builder`, `roles/artifactregistry.writer`, `roles/logging.logWriter`, `roles/eventarc.eventReceiver`, and `roles/run.invoker`.
  - GCP Node.js buildpacks execute `scripts.build` (`tsc`) during `--omit=dev` builds unless `"gcp-build": ""` is set in `functions/package.json`.
- **Fix**: Materialize service identities (`storage.googleapis.com`, `eventarc.googleapis.com`), apply all required IAM roles, set `"gcp-build": ""` in `functions/package.json`, and run `firebase deploy --only functions --force`.

## 7. Cloud Tasks `iam.serviceAccounts.actAs` & Region Routing
- **Cause**: `enqueueFirebaseTask` (`firebase-admin/functions`) defaults to `us-central1` for unqualified function names and attaches an OIDC token using the compute service account.
- **Fix**: Pass `locations/<REGION>/functions/<NAME>` when the function is outside `us-central1`, and grant `roles/iam.serviceAccountUser`, `roles/cloudtasks.enqueuer`, and `roles/run.invoker` to the App Hosting compute service account.

## 8. FCM Invalid Token Not Purged (`messaging/invalid-argument` vs `UNREGISTERED`)
- **Cause**: Completely malformed strings (e.g. `"not-a-token"`) return `400 INVALID_ARGUMENT`, whereas expired/uninstalled validly formatted tokens return `404 UNREGISTERED` (`messaging/registration-token-not-registered`), which triggers automatic token purging in `createSendPushNotificationTask`.

## 9. Next.js 16 Turbopack Error: `chunking context does not support external modules (request: node:fs)`
- **Cause**: Client components importing Node.js built-ins (`node:fs`) through shared modules.
- **Fix**: Keep client-imported modules strictly free of Node.js built-ins (`@pamberton/plugin-firebase/client` uses browser-safe `webappConfig.ts`).
