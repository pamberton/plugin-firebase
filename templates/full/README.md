# __APP_NAME__ (Payload CMS + Full Firebase Stack)

Generated with `@pamberton/plugin-firebase`.

## Included Capabilities

- Firebase Authentication + Google/GitHub/Microsoft/Apple SSO + Custom Claims RBAC
- Private Cloud Storage with V4 signed URLs & Uniform Bucket-Level Access (UBLA)
- Firebase App Check verification middleware & endpoint wrapper
- Payload Jobs with Cloud Scheduler OIDC verification & Cloud Tasks (`onTaskDispatched`)
- Gen 2 Cloud Functions for `sharp` image resizing + Cloud Vision SafeSearch moderation -> HMAC-signed webhook
- Firebase Remote Config Global sync + TTL server cache
- Firebase Cloud Messaging (`device-tokens` collection + chunked push task)
- Firestore CQRS real-time projection (`publishedOnly`) + Vector RAG k-NN search
- GCP Cloud Logging structured JSON logger

## Local Development

```bash
pnpm install
docker compose -f compose.mongodb.yml up -d
firebase emulators:start --only auth,firestore,storage
pnpm dev
```

## Deploy to Firebase

1. Run `pnpm typecheck` locally or in CI (`next.config.mjs` automatically skips redundant `tsc` and throwaway Turbopack FS build caches inside `FIREBASE_APP_HOSTING=1`, and `pnpm build` runs `plugin-firebase prune:apphosting` guarded by App Hosting CNB markers).
2. Provision Firestore, Cloud Storage, Secret Manager secrets (`DATABASE_URL`, `DATABASE_URL_OIDC`, `PAYLOAD_SECRET`, `FIREBASE_MEDIA_WEBHOOK_SECRET`, `CRON_SECRET`), and IAM roles.
3. Deploy rules, functions, and App Hosting:
   ```bash
   firebase deploy --only firestore:rules,storage,functions,apphosting --project __PROJECT_ID__
   ```
