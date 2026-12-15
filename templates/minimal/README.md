# __APP_NAME__ (Payload CMS + Firebase Minimal Template)

Generated with `@pamberton/plugin-firebase`.

## Local Development

```bash
pnpm install
# Start local MongoDB replica set (when using mongodb mode)
docker compose -f compose.mongodb.yml up -d
# Start Firebase Auth/Storage Emulators
firebase emulators:start --only auth,storage
# Start Payload + Next.js
pnpm dev
```

## Deploy to Firebase App Hosting

1. Run `pnpm typecheck` locally or in CI (`next.config.mjs` automatically skips redundant `tsc` and throwaway Turbopack FS build caches inside `FIREBASE_APP_HOSTING=1`, and `pnpm build` runs `plugin-firebase prune:apphosting` guarded by App Hosting CNB markers).
2. Create Secret Manager secrets (`DATABASE_URL`, `DATABASE_URL_OIDC` for MongoDB/Firestore Enterprise, `PAYLOAD_SECRET`).
3. Review `apphosting.yaml` and `firebase.json`.
4. Run `firebase deploy --only apphosting --project __PROJECT_ID__`.
