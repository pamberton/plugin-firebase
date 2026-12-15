# Authentication & User Synchronization

The authentication subsystem in `@pamberton/plugin-firebase` integrates **Firebase Auth** with **Payload 3.0 CMS**. It allows users to authenticate using Firebase ID Tokens (e.g. via Google SSO) while maintaining native Payload JWT session cookies and synchronization with the underlying database.

---

## Plugin Schema Enhancements

When [`firebasePlugin()`](../src/index.ts) runs during Payload initialization:

1. **Target Collection Identification**: Locates the users collection defined by `usersCollectionSlug` with the following fallback hierarchy:
   - `options.usersCollectionSlug`
   - `process.env.FIREBASE_USERS_COLLECTION_SLUG`
   - `config.admin?.user`
   - `'users'` (default)
2. **Layout-Aware Field Inspection**: Uses Payload's `flattenTopLevelFields` and `fieldAffectsData` to scan the collection for existing `firebaseUID` or `name` fields, even when nested inside layout containers (such as `row`, `collapsible`, or unnamed `tabs`).
3. **`firebaseUID` Field Injection**: Injects an indexed, unique `firebaseUID` text field with field-level access control into the collection if it does not already exist:
   ```ts
   {
     name: 'firebaseUID',
     type: 'text',
     access: {
       create: () => false,
       update: () => false,
     },
     admin: {
       position: 'sidebar',
       readOnly: true,
     },
     index: true,
     unique: true,
   }
   ```
4. **Admin Column Customization**: Automatically appends `firebaseUID` to `userCollection.admin.defaultColumns`.
5. **Strategy & Hook Registration**: Registers the custom authentication strategy, user sync hooks, and `/firebase-login` endpoint.

---

## Authentication Strategy (`createFirebaseStrategy`)

The strategy function [`createFirebaseStrategy()`](../src/auth/firebaseStrategy.ts) returns a Payload authentication strategy named `'firebase'` and delegates Firebase ID token resolution to [`resolveFirebaseUser()`](../src/auth/resolveFirebaseUser.ts).

### Execution Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant Strategy as createFirebaseStrategy
    participant Resolver as resolveFirebaseUser
    participant AdminSDK as Firebase Admin SDK
    participant PayloadDB as Payload DB
    participant Jose as jose (JWT Verify)

    Client->>Strategy: Request with Headers (Authorization / Cookie)
    alt Authorization Header has "Bearer <token>"
        Strategy->>Resolver: resolveFirebaseUser(payload, idToken, options)
        Resolver->>AdminSDK: verifyIdToken(token, true)
        alt Token Valid
            Resolver->>PayloadDB: find({ where: { firebaseUID: uid }, limit: 1 })
            alt User found by firebaseUID
                alt isUserLocked(user.lockUntil)
                    Resolver-->>Strategy: { success: false, reason: 'user_locked' }
                    Strategy-->>Client: { user: null }
                else Account Not Locked
                    Resolver-->>Strategy: { success: true, user }
                    Strategy-->>Client: { user }
                end
            else User not found by firebaseUID & email_verified
                Resolver->>PayloadDB: find({ where: { email: normalizedEmail }, limit: 1 })
                alt User found with different firebaseUID
                    Resolver-->>Strategy: { success: false, reason: 'uid_mismatch' }
                    Strategy-->>Client: { user: null }
                else User found without conflicting firebaseUID & not locked
                    Resolver->>PayloadDB: update({ id, data: { firebaseUID: uid } })
                    Resolver-->>Strategy: { success: true, user: updatedUser }
                    Strategy-->>Client: { user: updatedUser }
                else User not found & allowSSOSignup is true
                    Resolver->>PayloadDB: create({ email, firebaseUID, password, name })
                    Resolver-->>Strategy: { success: true, user: newUser }
                    Strategy-->>Client: { user: newUser }
                else User not found or email unverified
                    Resolver-->>Strategy: { success: false, reason }
                    Strategy-->>Client: { user: null }
                end
            end
        end
    end
    alt Firebase ID Token Verification fails or missing
        Strategy->>Jose: jwtVerify(payloadToken, secret)
        alt Valid Payload JWT for collection
            Strategy->>PayloadDB: findByID({ id, depth })
            alt Account Locked (isUserLocked) or Unverified (auth.verify && !_verified)
                Strategy-->>Client: { user: null }
            else Native Sessions Active (useSessions !== false)
                alt sid in user.sessions and not expired
                    Strategy-->>Client: { user: { ...user, _sid: sid } }
                else Session invalid or expired
                    Strategy-->>Client: { user: null }
                end
            else Sessions Disabled
                Strategy-->>Client: { user }
            end
        else Invalid or missing JWT
            Strategy-->>Client: { user: null }
        end
    end
```

### Verification Flow Breakdown

1. **Firebase ID Token Verification**:
   - Checks the `Authorization` header for a `Bearer <token>` string.
   - Delegates token resolution to [`resolveFirebaseUser()`](../src/auth/resolveFirebaseUser.ts):
     - Verifies the token with Firebase Admin SDK `getAuth().verifyIdToken(token, true)`.
     - **Step 1a (Lookup by `firebaseUID`)**: Queries Payload DB (`limit: 1, pagination: false`) for `firebaseUID: decodedToken.uid`. If found, checks account lock status via `isUserLocked(user.lockUntil)`. Returns `user_locked` if currently locked.
     - **Step 1b (Verified Email Fallback & Link)**: If not found by `firebaseUID` and `decodedToken.email_verified === true` (when `requireEmailVerified` is enabled, which is the default), queries Payload DB for normalized email (`toLowerCase().trim()`).
       - **UID Mismatch Protection**: If the matched user document already has a different `firebaseUID` attached, resolution is aborted with `reason: 'uid_mismatch'` to prevent account takeover.
       - If the user is locked, resolution is aborted with `reason: 'user_locked'`.
       - If valid, links `firebaseUID` to the document and returns the updated user.
     - **Step 1c (SSO Auto-Provisioning)**: If no user exists and `allowSSOSignup` is `true`, creates a new Payload user with a cryptographically secure random password (`crypto.randomBytes(24).toString('base64url')`) and normalized email.
     - Returns `{ success: true, user }` or `{ success: false, reason: 'email_unverified' | 'sso_disabled' | 'uid_mismatch' | 'user_locked' }`.

2. **Payload JWT & Session Verification (Fallback)**:
   - If no valid Firebase ID Token is present, attempts to read a Payload JWT from:
     - `Authorization: JWT <token>` or `Authorization: Bearer <token>` header.
     - `payload-token` cookie via parsed `Cookie` header.
     - Next.js server cookie store (`import('next/headers')`) if running in a Next.js server context.
   - Verifies the signature using `jose` library's `jwtVerify()` with `payload.secret` and confirms that the token's `collection` claim matches `usersCollectionSlug`.
   - Fetches the user document by ID using configured `depth` (`isGraphQL ? 0 : authConfig?.depth`).
   - **Account Lock Enforcement**: Rejects with `user: null` if `isUserLocked(user.lockUntil)` evaluates to `true`.
   - **Email Verification Enforcement**: If `collection.auth.verify` is enabled, rejects with `user: null` unless `user._verified === true`.
   - **Native Session Support (`useSessions`)**:
     - When `collection.auth.useSessions !== false` (Payload 3.x default), checks whether `decodedPayload.sid` is present and active in `user.sessions`.
     - Verifies session expiration (`new Date(session.expiresAt) > new Date()`).
     - Binds `_sid: decodedPayload.sid` to the authenticated user object so downstream Payload code recognizes the active session.

---

## User Synchronization Hooks (`syncWithFirebase.ts`)

To prevent drift between Payload database users and Firebase Auth, two collection hooks are registered on the target user collection in [`src/collections/Users/hooks/syncWithFirebase.ts`](../src/collections/Users/hooks/syncWithFirebase.ts):

### 1. `beforeUserChange` Hook

- **Sync Bypass**: If `req.context?.skipFirebaseSync` or `context?.skipFirebaseSync` is `true`, synchronization is skipped immediately.
- **On `create` operation**:
  - Checks if `data.firebaseUID` is missing.
  - Queries Firebase Auth by normalized email via `getAuth().getUserByEmail(normalizedEmail)`.
  - If the user exists in Firebase Auth, links `data.firebaseUID = existingUser.uid`.
  - If `auth/user-not-found`, creates a new Firebase Auth user via `getAuth().createUser({ email, password, displayName })` and assigns `data.firebaseUID = newFirebaseUser.uid`.
- **On `update` operation**:
  - Guards `firebaseUID` against overwrite if `originalDoc.firebaseUID` is already populated.
  - Checks if `email`, `password`, or `name` changed relative to `originalDoc`.
  - When `name` is cleared to an empty string (`''`) or `null`, passes `displayName: null` to Firebase Admin to clear the display name in Firebase Auth.
  - Calls `getAuth().updateUser(uid, updateParams)` to mirror changes to Firebase Auth.
- Logs any non-fatal Firebase Admin errors via `req.payload.logger.warn`.

### 2. `afterUserDelete` Hook

- **Sync Bypass**: If `req.context?.skipFirebaseSync` or `context?.skipFirebaseSync` is `true`, deletion sync is skipped immediately.
- Triggered after a Payload user document is deleted.
- If `doc.firebaseUID` exists, calls `getAuth().deleteUser(doc.firebaseUID)` to purge the user from Firebase Auth.

---

## Firebase Login Endpoint (`firebaseLoginEndpoint`)

The endpoint factory [`firebaseLoginEndpoint()`](../src/endpoints/firebaseLogin.ts) creates a POST handler mounted at `/${userSlug}/firebase-login` and `/api/${userSlug}/firebase-login`.

### Endpoint Capabilities & Execution Flow

1. **Token Extraction**: Extracts `idToken` from the JSON request body (`body.idToken`) or `Authorization: Bearer <idToken>` header.
2. **Identity Resolution**: Delegates to [`resolveFirebaseUser()`](../src/auth/resolveFirebaseUser.ts) with real-time Firebase Admin verification (`verifyIdToken(idToken, true)`):
   - Rejects locked accounts (`reason: 'user_locked'`).
   - Prevents cross-UID account takeover on email collisions (`reason: 'uid_mismatch'`).
   - Enforces email verification requirement (`reason: 'email_unverified'`).
   - Respects SSO signup settings (`reason: 'sso_disabled'`).
   - Returns `401 Unauthorized` with `{ success: false, reason }` upon rejection.
3. **`beforeLogin` Lifecycle Hook**: Executes any configured collection-level `beforeLogin` hooks before issuing credentials.
4. **Native Session Management (`useSessions`)**:
   - If `collection.auth.useSessions !== false` (Payload 3.x default), generates a cryptographically secure session ID (`crypto.randomUUID()`).
   - Prunes expired sessions from `user.sessions` based on `expiresAt` timestamps.
   - Appends the new session entry and updates the database record with `updatedAt: null` to prevent unnecessary cache invalidation.
5. **JWT Generation**:
   - Gathers user claims marked `saveToJWT: true` using Payload's `getFieldsToSign`.
   - Embeds `sid` into token payload when sessions are enabled.
   - Signs the token with `jwtSign` respecting collection-level token expiration.
6. **Cookie & CORS Headers**:
   - Constructs standard Payload auth cookies via `generatePayloadCookie` (respecting `cookiePrefix`, domain, path, secure flag, and sameSite).
   - Attaches CORS headers using `headersWithCors`.
7. **`afterLogin` Lifecycle Hook**: Triggers any configured collection-level `afterLogin` hooks.
8. **Response**: Returns JSON `{ success: true, token, user }`.

---

## Client Admin SSO Component (`BeforeLogin.tsx`)

The [`BeforeLogin`](../src/components/BeforeLogin.tsx) React component is automatically registered in Payload's Admin UI config under `config.admin.components.beforeLogin`.

- **Theme & Dark Mode Support**: Built with Payload design tokens and CSS theme variables (`var(--theme-elevation-...)`, `var(--theme-error-500)`, `var(--theme-text)`), providing clean visuals across light and dark modes.
- **Embedded Animation**: Features a self-contained SVG loader using `<animateTransform>` that does not depend on global CSS keyframe stylesheets.
- **Collection Slug Resolution**: Resolves the target users collection slug in priority order:
  1. `usersCollectionSlug` prop
  2. `process.env.NEXT_PUBLIC_FIREBASE_USERS_COLLECTION_SLUG`
  3. `process.env.FIREBASE_USERS_COLLECTION_SLUG`
  4. `'users'` (default fallback)
- **Props (`BeforeLoginProps`)**:
  - `adminRoute?: string`: Optional custom Admin UI path (defaults to `/admin` or derived from current `<adminRoute>/login` path).
  - `apiRoute?: string`: Optional custom API endpoint path (defaults to `/api/${usersCollectionSlug}/firebase-login`).
  - `usersCollectionSlug?: string`: Target user collection slug.
- **Behavior**:
  1. User clicks **"Sign in with Google"**.
  2. Calls `signInWithPopup(auth, googleProvider)` using Firebase Client SDK.
  3. Obtains `idToken = await result.user.getIdToken()`.
  4. POSTs `idToken` to `/api/${usersCollectionSlug}/firebase-login`.
  5. Upon success, redirects the browser window to a safe relative `?redirect=` query target or `/admin`.

---

## Firebase SDK Initialization Reference

### Admin SDK (`firebase-admin.ts`)

Defined at [`src/lib/firebase-admin.ts`](../src/lib/firebase-admin.ts):
- Automatically sets `process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'` when `USE_FIREBASE_EMULATOR === 'true'` or `projectId` starts with `'demo-'`.
- Resolves Project ID from `FIREBASE_PROJECT_ID` or `NEXT_PUBLIC_FIREBASE_PROJECT_ID`.
- Exports singleton [`firebaseAdminApp`](../src/lib/firebase-admin.ts).

### Client SDK (`firebase-client.ts`)

Defined at [`src/lib/firebase-client.ts`](../src/lib/firebase-client.ts) and exported from `@pamberton/plugin-firebase/client`:
- Initializes Firebase Web App with fallback or environment credentials.
- Automatically connects `auth` to the Auth Emulator (`127.0.0.1:9099`) when running in browser emulator mode.
- Exports [`auth`](../src/lib/firebase-client.ts) and [`googleProvider`](../src/lib/firebase-client.ts).
