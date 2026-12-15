---
name: payload-firebase
description: >-
  Guides cleanslate installation and brownfield migration of Payload CMS 3.x
  applications onto Firebase and Google Cloud Platform using @pamberton/plugin-firebase.
  Covers Firebase App Hosting env passing (apphosting.yaml, apphosting.emulator.yaml,
  FIREBASE_WEBAPP_CONFIG), dual-phase Firestore Enterprise (SCRAM + OIDC) or Cloud SQL
  PostgreSQL, Firebase Auth + SSO + Custom Claims RBAC, private Cloud Storage with V4
  signed URLs, App Check, Cloud Scheduler OIDC + Cloud Tasks, Gen 2 Cloud Functions,
  Remote Config, FCM, and Firestore CQRS + Vector RAG.
---

# Payload CMS 3.x + Firebase Installation & Migration Skill

Use this skill whenever setting up a new Payload CMS 3.x project on Firebase/GCP (**cleanslate / greenfield**) or migrating an existing Payload CMS 3.x application onto Firebase App Hosting and Google Cloud services (**brownfield**).

## Quick Install

- **Install skill**: `npx skills add pamberton/plugin-firebase --skill payload-firebase`
- **Scaffold cleanslate app**: `npx @pamberton/plugin-firebase create my-app`
- **Initialize brownfield app**: `npx @pamberton/plugin-firebase init`

---

## Decision Tree: Cleanslate vs. Brownfield

1. **Starting a brand-new Payload CMS 3.x + Firebase app?**
   -> Follow **Cleanslate (Greenfield)** below and read [Cleanslate Setup](references/cleanslate-setup.md).
2. **Adding Firebase Auth, Storage, App Hosting, or GCP services to an existing Payload 3.x app?**
   -> Follow **Brownfield Migration** below and read [Brownfield Migration](references/brownfield-migration.md).
3. **Configuring `apphosting.yaml`, `apphosting.emulator.yaml`, or `FIREBASE_WEBAPP_CONFIG`?**
   -> Read [App Hosting Env Passing](references/apphosting-env.md).
4. **Hitting GCP/Firebase deploy, IAM, Firestore, Cloud Functions, or Remote Config errors?**
   -> Read [Troubleshooting](references/troubleshooting.md).

---

## Cleanslate (Greenfield) Quick Workflow

1. **Scaffold the project**:
   ```bash
   npx @pamberton/plugin-firebase create my-app --template full --db mongodb --project <PROJECT_ID> --region asia-southeast1
   # Options: --template full|minimal, --db mongodb|postgres
   ```
2. **Choose your primary database**:
   - **Option A (`mongodb`, Firestore Enterprise)**: Uses `withFirebaseDb()` with split build (`DATABASE_URL` SCRAM-SHA-256) and runtime (`DATABASE_URL_OIDC` keyless IAM OIDC). Provision a separate `(default)` Native Firestore DB if using CQRS projections or Vector RAG.
   - **Option B (`postgres`, Cloud SQL for PostgreSQL)**: Uses `withFirebasePostgresDb()` with Unix socket support (`CLOUD_SQL_CONNECTION_NAME`) and SQL Connect (`schema.gql`) DDL guard.
3. **Enable GCP/Firebase APIs & IAM roles** (see [Cleanslate Setup](references/cleanslate-setup.md) for the exact command list).
4. **Provision secrets & App Hosting**:
   - Store `DATABASE_URL`, `DATABASE_URL_OIDC` (if MongoDB), `PAYLOAD_SECRET`, `FIREBASE_MEDIA_WEBHOOK_SECRET`, and `CRON_SECRET` in Cloud Secret Manager.
   - Configure `apphosting.yaml` (using `withFirebaseAppHosting()` in `next.config.mjs` so `FIREBASE_WEBAPP_CONFIG` automatically populates `NEXT_PUBLIC_FIREBASE_*`).
   - Grant App Hosting access (`firebase apphosting:secrets:grantaccess ...`) and deploy (`firebase deploy --only firestore:rules,storage,apphosting,functions`).
5. **Create Cloud Scheduler OIDC job** targeting `https://<APP_HOSTING_URL>/api/payload-jobs/run` (never rely on in-process `jobs.autoRun` on Cloud Run).

---

## Brownfield Migration Quick Workflow

1. **Install dependencies** (`@pamberton/plugin-firebase`, `firebase`, `firebase-admin`, plus `@payloadcms/plugin-cloud-storage` if using Storage).
2. **Run initializer** in the existing app root:
   ```bash
   npx @pamberton/plugin-firebase init --project <PROJECT_ID> --db mongodb
   ```
   Generates `apphosting.yaml`, `apphosting.emulator.yaml`, `firestore.rules`, and `storage.rules` without overwriting existing files unless `--force` is passed.
3. **Wrap `next.config.mjs` with `withFirebaseAppHosting()`** so local YAML files hydrate dev env and `FIREBASE_WEBAPP_CONFIG` hydrates client env at build time.
4. **Wrap `db` and `jobs` in `payload.config.ts`**:
   - `db: withFirebaseDb()` (or `withFirebasePostgresDb({ sqlConnect: { enabled: true } })`)
   - `jobs: withFirebaseJobs(...)` (disables `autoRun` on serverless runtimes, attaches fail-closed Google OIDC verification)
   - `logger: isServerlessRuntime() ? createGcpLogger() : undefined`
5. **Migrate existing users safely**:
   - Add `firebasePlugin({ allowSSOSignup: false, requireEmailVerified: true })` (start conservative).
   - For batch imports/scripts touching existing users, pass `context: { skipFirebaseSync: true }` to avoid unwanted Auth API mutations during migrations.
   - Let existing verified users link automatically on first Firebase SSO login (protected against takeover by `uid_mismatch` checks).
6. **Note on Transactional Email**:
   - Do **not** use Firebase's sunsetting `firestore-send-email` extension (sunsets March 31, 2027). Keep or configure a direct REST/SMTP Payload adapter (`@payloadcms/email-resend`, `@payloadcms/email-nodemailer`, etc.).
