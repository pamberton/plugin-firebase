# App Hosting Environment Passing Reference

`@pamberton/plugin-firebase/apphosting` provides first-class support for defining configuration in `apphosting.yaml` and `apphosting.emulator.yaml` and consuming Firebase App Hosting's injected environment variables.

## How Env Resolution & Precedence Works

1. **Client Config (`FIREBASE_WEBAPP_CONFIG`)**:
   Firebase App Hosting automatically injects `FIREBASE_WEBAPP_CONFIG` during Cloud Build. Wrapping `next.config.mjs` with `withFirebaseAppHosting()` parses `FIREBASE_WEBAPP_CONFIG` and automatically populates any unset `NEXT_PUBLIC_FIREBASE_*` variables (`API_KEY`, `AUTH_DOMAIN`, `PROJECT_ID`, `STORAGE_BUCKET`, `MESSAGING_SENDER_ID`, `APP_ID`, `MEASUREMENT_ID`) into `nextConfig.env`.
2. **Server Config (`FIREBASE_CONFIG`)**:
   `resolveFirebaseEnv()`, `firebase-admin.ts`, and `firebaseStorageAdapter.ts` automatically fall back to `FIREBASE_CONFIG` and `FIREBASE_WEBAPP_CONFIG` when `FIREBASE_PROJECT_ID` or `FIREBASE_STORAGE_BUCKET` are omitted.
3. **Local YAML Hydration (`loadAppHostingEnv`)**:
   In non-production (`NODE_ENV !== 'production'` and `!process.env.FIREBASE_APP_HOSTING`), `withFirebaseAppHosting()` loads `apphosting.yaml` followed by `apphosting.emulator.yaml` (later files override earlier ones; already-set `process.env` vars win unless `{ override: true }`).
4. **Programmatic Precedence**:
   Inline JavaScript options passed to `firebasePlugin({...})`, `withFirebaseDb({...})`, `firebaseStorage({...})`, `BeforeLogin`, and `createCloudSchedulerAccessHandler({...})` **always override** environment variables.

## Supported `apphosting.yaml` Plugin Variables

| Variable | Feature | Example Value |
| :--- | :--- | :--- |
| `DATABASE_URL` | Primary DB (Build SCRAM / Local / Postgres) | `secret: DATABASE_URL` (`availability: [BUILD]`) |
| `DATABASE_URL_OIDC` | Firestore Enterprise Runtime OIDC | `secret: DATABASE_URL_OIDC` (`availability: [RUNTIME]`) |
| `CLOUD_SQL_CONNECTION_NAME` | Cloud SQL Postgres Unix Socket | `project:region:instance` |
| `FIREBASE_PROJECT_ID` | Admin SDK / Remote Config / Firestore | `my-project-id` |
| `FIREBASE_STORAGE_BUCKET` | Private Media Storage Bucket | `my-project-id.firebasestorage.app` |
| `FIREBASE_STORAGE_ACL` | Storage ACL (`private` \| `publicRead`) | `private` |
| `FIREBASE_STORAGE_SIGNED_URLS` | Enable V4 Signed URLs | `true` |
| `FIREBASE_ALLOW_SSO_SIGNUP` | Auto-provision SSO users | `true` |
| `FIREBASE_REQUIRE_EMAIL_VERIFIED` | Require verified email on SSO link | `true` |
| `NEXT_PUBLIC_FIREBASE_SSO_PROVIDERS` | Admin login SSO buttons | `google,github` |
| `NEXT_PUBLIC_FIREBASE_AUTH_MODE` | `popup` \| `redirect` | `popup` |
| `FIREBASE_CUSTOM_CLAIMS_ENABLED` | Sync user role fields to Custom Claims | `true` |
| `FIREBASE_CUSTOM_CLAIMS_FIELDS` | Comma-separated claim fields | `role` |
| `FIREBASE_CUSTOM_CLAIMS_REVOKE_ON_CHANGE` | Revoke refresh tokens on claim change | `true` |
| `FIREBASE_APP_CHECK_ENABLED` | Enforce App Check on `/firebase-login` | `true` |
| `FIREBASE_APP_CHECK_CONSUME` | Replay protection (`consume: true`) | `false` |
| `NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY` | Browser reCAPTCHA v3 / Enterprise key | `6Lc...` |
| `FIREBASE_JOBS_OIDC_AUDIENCE` | Cloud Scheduler OIDC `aud` claim | `https://my-app.hosted.app` |
| `FIREBASE_JOBS_ALLOWED_SERVICE_ACCOUNTS` | Allowed scheduler service accounts | `sa@project.iam.gserviceaccount.com` |
| `FIREBASE_CLOUD_TASK_QUEUE` | Gen 2 `onTaskDispatched` queue path | `locations/asia-southeast1/functions/processHeavyJob` |
| `FIREBASE_MEDIA_CALLBACK_ENABLED` | Enable `/api/firebase/media-callback` | `true` |
| `FIREBASE_MEDIA_CALLBACK_COLLECTIONS` | Allowed upload collection slugs | `media` |
| `FIREBASE_MEDIA_WEBHOOK_SECRET` | HMAC-SHA256 webhook secret | `secret: FIREBASE_MEDIA_WEBHOOK_SECRET` |
| `FIREBASE_DEVICE_TOKENS_ENABLED` | Register `device-tokens` & `firebase-send-push` | `true` |
| `FIREBASE_REMOTE_CONFIG_GLOBALS` | Comma-separated Global slugs to sync | `site-settings` |
| `FIREBASE_REMOTE_CONFIG_TEMPLATE_TYPE` | `client` \| `server` | `server` |
| `FIREBASE_FIRESTORE_PROJECTIONS` | Comma-separated collection slugs for CQRS | `posts` |
| `FIREBASE_FIRESTORE_PROJECTIONS_PUBLISHED_ONLY` | Delete unpublished drafts from Firestore | `true` |
| `FIREBASE_VECTOR_SYNC_ENABLED` | Enable vector embedding hook in starter | `true` |

## Programmatic & CLI YAML Generation

```bash
npx @pamberton/plugin-firebase generate:apphosting \
  --project my-project-id \
  --db mongodb \
  --features auth,storage,claims,jobs,functions,remote-config,messaging,firestore,vector
```

## App Hosting Build Optimizations

Managed Firebase App Hosting runs ephemeral 2-vCPU Cloud Build containers with CNB layer caching disabled, so `@pamberton/plugin-firebase/apphosting` includes three build-only optimizations strictly gated on App Hosting environment markers (leaving local dev and CI unaffected):

1. **Next.js build optimization (`withFirebaseAppHosting`, `optimizeBuild`)**:
   When `FIREBASE_APP_HOSTING === '1'`, `withFirebaseAppHosting()` automatically sets `typescript.ignoreBuildErrors = true` (avoiding duplicate `tsc` if CI already runs `pnpm typecheck`) and `experimental.turbopackFileSystemCacheForBuild = false` (skipping throwaway disk cache writes on ephemeral builders). Explicit properties on `nextConfig` or `optimizeBuild: false` override these defaults.
2. **Guarded post-build workspace pruner (`prune:apphosting` / `pruneAppHostingBuild`)**:
   Append `&& plugin-firebase prune:apphosting` to `"build"` in `package.json` (included in starter templates). It is a no-op unless all three App Hosting CNB markers (`FIREBASE_APP_HOSTING=1`, `X_GOOGLE_TARGET_PLATFORM=fah`, `BUILDER_OUTPUT`) are set, verifies `.next/standalone/.../server.js` and `.next/static` exist before deleting anything, and prunes `.next/{cache,server,diagnostics,types}`, `.pnpm-store`, and `node_modules` (workaround for `b/432285470` in monorepos).
3. **Turborepo monorepos (`--turborepo`, `APP_HOSTING_PASSTHROUGH_ENV`)**:
   - Pass `--turborepo` to `generate:apphosting` (or `buildOptimizations: { turborepo: true }` in `defineAppHostingConfig()`) to emit `TURBO_CACHE: "local:"` and `TURBO_TELEMETRY_DISABLED: "1"` (`availability: [BUILD]`).
   - Declare `globalPassThroughEnv: ["FIREBASE_APP_HOSTING", "X_GOOGLE_TARGET_PLATFORM", "BUILDER_OUTPUT"]` (exported as `APP_HOSTING_PASSTHROUGH_ENV`) in `turbo.json` so Turborepo strict env mode does not strip App Hosting markers from child tasks.
