# Cleanslate (Greenfield) Setup Guide

## 1. Scaffold the Starter Project

```bash
# Public (once published to npm / GitHub):
npx @pamberton/plugin-firebase create my-cms --template full --db mongodb --project <PROJECT_ID> --region asia-southeast1

# Private / Local checkout:
node /path/to/plugin-firebase/dist/cli/index.js create my-cms --template full --db mongodb --project <PROJECT_ID> --region asia-southeast1
```

Available templates:
- `full`: Auth + SSO + Custom Claims RBAC, Private Cloud Storage, App Check, Cloud Scheduler OIDC + Cloud Tasks, Gen 2 Media Resize & Cloud Vision Moderation Functions, Remote Config Global sync + server cache, FCM `device-tokens` + push task, Firestore CQRS + Vector RAG, and GCP Cloud Logging.
- `minimal`: Auth + SSO, Private Cloud Storage, and App Hosting env passing.

## 2. Enable Required APIs

```bash
gcloud services enable \
  firebaseapphosting.googleapis.com \
  firestore.googleapis.com \
  firebasestorage.googleapis.com \
  storage.googleapis.com \
  cloudfunctions.googleapis.com \
  cloudbuild.googleapis.com \
  eventarc.googleapis.com \
  run.googleapis.com \
  cloudscheduler.googleapis.com \
  cloudtasks.googleapis.com \
  secretmanager.googleapis.com \
  firebaseremoteconfig.googleapis.com \
  fcm.googleapis.com \
  firebaseappcheck.googleapis.com \
  vision.googleapis.com \
  artifactregistry.googleapis.com \
  identitytoolkit.googleapis.com \
  iamcredentials.googleapis.com \
  --project <PROJECT_ID>
```

## 3. Provision Databases & Storage

### Option A: Firestore Enterprise (MongoDB Compatibility) + Native `(default)` Firestore
```bash
# Primary CMS database (MongoDB wire protocol)
gcloud firestore databases create \
  --database=payload \
  --location=asia-southeast1 \
  --edition=enterprise \
  --enable-mongodb-compatible-data-access \
  --project=<PROJECT_ID>

# Capture UID for *.asia-southeast1.firestore.goog hostname
DB_UID=$(gcloud firestore databases describe --database=payload --project=<PROJECT_ID> --format="value(uid)")

# Create SCRAM user for Cloud Build phase (Cloud Build has no Metadata Server)
gcloud firestore user-creds create build-user --database=payload --project=<PROJECT_ID>

# IMPORTANT: CLI-created user-creds require an explicit IAM binding
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="principal://firestore.googleapis.com/projects/<PROJECT_NUMBER>/name/databases/payload/userCreds/build-user" \
  --role="roles/datastore.user" \
  --condition="expression=resource.name == \"projects/<PROJECT_ID>/databases/payload\",title=build-user-firestore-access"

# Optional: Native (default) database for CQRS projections & Vector RAG
gcloud firestore databases create \
  --database='(default)' \
  --location=asia-southeast1 \
  --type=firestore-native \
  --project=<PROJECT_ID>

# Vector index for posts_vectors (adjust dimension to match your embedding model)
gcloud firestore indexes composite create \
  --database='(default)' \
  --collection-group=posts_vectors \
  --query-scope=COLLECTION \
  --field-config='vector-config={"dimension":"16","flat":{}},field-path=embedding' \
  --project=<PROJECT_ID>
```

### Option B: Cloud SQL for PostgreSQL
Provision a Cloud SQL PostgreSQL instance, enable Cloud SQL Admin API (`sqladmin.googleapis.com`), create a database/user, and set `CLOUD_SQL_CONNECTION_NAME` (`project:region:instance`) plus `DATABASE_URL` in Secret Manager.

### Default Firebase Storage Bucket (UBLA)
Provision the default `.firebasestorage.app` bucket via Firebase Console or the Firebase Storage API (never via raw `gcloud storage buckets create` on `.firebasestorage.app`):
```bash
TOKEN=$(gcloud auth print-access-token)
curl -s -X POST "https://firebasestorage.googleapis.com/v1beta/projects/<PROJECT_ID>/defaultBucket" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"location": "asia-southeast1"}'

gcloud storage buckets update gs://<PROJECT_ID>.firebasestorage.app \
  --uniform-bucket-level-access \
  --project=<PROJECT_ID>
```

## 4. Materialize Service Identities & Bind IAM Roles

```bash
gcloud beta services identity create --service=storage.googleapis.com --project=<PROJECT_ID>
gcloud beta services identity create --service=eventarc.googleapis.com --project=<PROJECT_ID>

COMPUTE_SA="firebase-app-hosting-compute@<PROJECT_ID>.iam.gserviceaccount.com"
for ROLE in \
  roles/datastore.user \
  roles/storage.objectAdmin \
  roles/iam.serviceAccountTokenCreator \
  roles/iam.serviceAccountUser \
  roles/cloudtasks.enqueuer \
  roles/run.invoker \
  roles/secretmanager.secretAccessor \
  roles/firebase.sdkAdminServiceAgent; do
  gcloud projects add-iam-policy-binding <PROJECT_ID> \
    --member="serviceAccount:${COMPUTE_SA}" --role="$ROLE" --condition=None --quiet
done

# Default compute SA (used by Gen 2 Cloud Functions & Cloud Build)
DEFAULT_SA="<PROJECT_NUMBER>-compute@developer.gserviceaccount.com"
for ROLE in \
  roles/datastore.user \
  roles/storage.objectAdmin \
  roles/eventarc.eventReceiver \
  roles/run.invoker \
  roles/cloudbuild.builds.builder \
  roles/artifactregistry.writer \
  roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding <PROJECT_ID> \
    --member="serviceAccount:${DEFAULT_SA}" --role="$ROLE" --condition=None --quiet
done

# Eventarc Storage + PubSub service agents
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:service-<PROJECT_NUMBER>@gs-project-accounts.iam.gserviceaccount.com" \
  --role="roles/pubsub.publisher" --condition=None --quiet
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:service-<PROJECT_NUMBER>@gcp-sa-pubsub.iam.gserviceaccount.com" \
  --role="roles/iam.serviceAccountTokenCreator" --condition=None --quiet
```

## 5. Secrets, App Hosting Backend, Functions & Scheduler

1. Create Secret Manager secrets (`DATABASE_URL`, `DATABASE_URL_OIDC` for MongoDB, `PAYLOAD_SECRET`, `FIREBASE_MEDIA_WEBHOOK_SECRET`, `CRON_SECRET`).
2. Create the App Hosting backend:
   ```bash
   firebase apphosting:backends:create \
     --project <PROJECT_ID> \
     --backend <BACKEND_ID> \
     --primary-region asia-southeast1 \
     --root-dir / \
     --app <FIREBASE_WEB_APP_ID> \
     --service-account firebase-app-hosting-compute@<PROJECT_ID>.iam.gserviceaccount.com
   ```
3. Grant secret access & deploy:
   ```bash
   firebase apphosting:secrets:grantaccess DATABASE_URL,DATABASE_URL_OIDC,PAYLOAD_SECRET,FIREBASE_MEDIA_WEBHOOK_SECRET,CRON_SECRET \
     --backend <BACKEND_ID> --project <PROJECT_ID>
   firebase deploy --only firestore:rules,storage,apphosting --project <PROJECT_ID>
   ```
4. Configure `functions/.env` (using `MEDIA_WEBHOOK_SECRET` and `DEPLOY_REGION`, **never** `FIREBASE_*` or `FUNCTION_REGION`), then deploy Gen 2 functions:
   ```bash
   firebase deploy --only functions --force --project <PROJECT_ID>
   ```
5. Create the Cloud Scheduler OIDC job for `/api/payload-jobs/run`:
   ```bash
   gcloud scheduler jobs create http payload-jobs-runner \
     --location=asia-southeast1 \
     --schedule="*/15 * * * *" \
     --uri="https://<APP_HOSTING_URL>/api/payload-jobs/run" \
     --http-method=GET \
     --oidc-service-account-email="firebase-app-hosting-compute@<PROJECT_ID>.iam.gserviceaccount.com" \
     --oidc-token-audience="https://<APP_HOSTING_URL>" \
     --project=<PROJECT_ID>
   ```
