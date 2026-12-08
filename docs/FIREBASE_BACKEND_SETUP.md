# Mahi Remote — Firebase backend and Google AI Studio setup

## Target architecture

- **Android client:** native Kotlin/Jetpack Compose APK.
- **Firebase Authentication:** anonymous sign-in creates a Firebase UID for each app installation. No email, PIN, or visible login screen is required.
- **Cloud Firestore:** stores device identity bindings, one-time pairing codes, and session records. Direct client access is denied by firestore.rules.
- **Cloud Run:** hosts the HTTPS API and persistent WebSocket signaling service. It verifies Firebase ID tokens and the Android Keystore challenge-response before accepting Android device connections.
- **WebRTC:** sends screen video peer-to-peer. Firebase/Cloud Run manage identity, pairing, and signaling; the backend does not need to relay the video.
- **Coturn:** provides TURN relay for networks where direct WebRTC connectivity is blocked by NAT/firewall rules.

Google AI Studio can build the Android client and provision its Firebase Auth/Firestore integration, but the Android APK itself does not host a persistent server runtime. Cloud Run is deliberately retained for WebSocket signaling; Firestore is the Firebase database. This is not a Firebase Functions-only signaling design.

## 1. Set up one Firebase project

1. Open Google AI Studio Build mode and import mahimahfud-ui/Mahi-Remote from GitHub.
2. Connect the Firebase project that will be shared by all Mahi Remote phones. Do not create a different project for each device.
3. Register an Android app with this exact application ID: com.aistudio.mahiremote.bqpjku.
4. In Firebase Console → Authentication → Sign-in method, enable **Anonymous** sign-in.
5. Create the Cloud Firestore database in a region close to the expected users.
6. Download the matching google-services.json for this Android app and place it at app/google-services.json. Do not use a config file from another Firebase project.
7. Deploy the repository's restrictive Firestore rules and indexes:

~~~bash
firebase deploy --only firestore:rules,firestore:indexes
~~~

The Firebase client configuration file identifies the project; it is not a backend service credential. Never put a service-account private key in the APK or commit one to GitHub.

## 2. Deploy the signaling backend to Cloud Run

The backend runtime needs a dedicated Google Cloud service account. Grant that account **Cloud Datastore User** (roles/datastore.user) for Firestore access. Use Application Default Credentials on Cloud Run; do not create or upload a service-account key JSON.

Enable the required Google Cloud APIs (Cloud Run, Cloud Build, Artifact Registry, Firestore, and Secret Manager), then deploy from the repository root:

~~~bash
gcloud run deploy mahi-remote-signaling \
  --source backend \
  --region asia-southeast1 \
  --service-account mahi-remote-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com \
  --allow-unauthenticated \
  --max-instances 1 \
  --timeout 3600 \
  --set-env-vars FIREBASE_PROJECT_ID=YOUR_PROJECT_ID,NODE_ENV=production,PORT=8080 \
  --set-secrets ADMIN_API_KEY=MAHI_REMOTE_ADMIN_KEY:latest,JWT_SECRET=MAHI_REMOTE_JWT_SECRET:latest
~~~

Replace YOUR_PROJECT_ID and the service-account name with values from the Firebase/Google Cloud project. Store ADMIN_API_KEY, JWT_SECRET, TURN_SHARED_SECRET, and Live UI signing keys in Secret Manager. Add TURN_DOMAIN, TURN_PORT, and the Live UI public/private key environment variables through the Cloud Run service configuration. Generate a **new** Live UI signing key pair; never reuse the old private key found in Git history.

Keep --max-instances 1 for this version. Pending pair requests and active signaling routes are still held in process memory, even though device identity and pairing-code records are stored in Firestore. Multiple Cloud Run instances would not share the active in-memory session map. Do not scale horizontally until that state is moved into a shared transactional store.

The deployed Cloud Run URL must be HTTPS. The Android client changes https:// to wss:// for the /ws signaling endpoint. Open the app's Backend Settings and enter the deployed HTTPS base URL (no trailing slash). The legacy sample hostname in the source is not a deployed service.

## 3. Local backend development

Use Node.js 22 or later:

~~~bash
cd backend
npm install
npm run build
npm test
~~~

For local Firestore/Admin SDK access, use your own Google Cloud developer credentials:

~~~bash
gcloud auth application-default login
~~~

Set FIREBASE_PROJECT_ID in a local, untracked .env. Production Cloud Run uses its attached service account. Never commit .env, service-account JSON, PEM private keys, keystores, or APK signing keys.

## 4. Pairing and Android owner consent

1. Install the app on the receiver phone and the controller phone.
2. On the receiver, create a fresh one-time pairing code.
3. Enter that code on the controller.
4. Review the requested scopes on the receiver and explicitly approve them.
5. For screen sharing, accept Android's MediaProjection system dialog.
6. For remote taps/gestures, the receiver owner must manually enable **Mahi Remote Input Service** in Android Settings → Accessibility.
7. Keep the persistent screen-sharing notification and in-app emergency stop available during the session.

This app uses public Android APIs. It cannot silently grant screen capture or Accessibility, bypass a secure lock screen, operate on password/secure surfaces that Android blocks, or obtain raw ADB/root privileges from an ordinary APK.

## 5. Google AI Studio finishing prompt

After importing the repo and connecting the Firebase project, paste this into the AI Studio Android agent:

> Continue the existing Mahi Remote Kotlin/Jetpack Compose Android project; do not regenerate it as a web app and do not replace its current UI. Keep applicationId com.aistudio.mahiremote.bqpjku. Use the Firebase project already connected in AI Studio and its matching app/google-services.json. Enable Firebase Authentication anonymous sign-in with no visible email/PIN login. Keep Firebase ID-token verification on the backend and preserve Android Keystore challenge-response device identity. The backend uses Cloud Firestore through Firebase Admin on Cloud Run; do not add PostgreSQL, Supabase, hard-coded service-account credentials, or secrets in the APK. Preserve the existing MediaProjection foreground service, WebRTC sender/viewer, one-time receiver-approved pairing scopes, AccessibilityService gesture dispatcher, file allowlist, audit log, and emergency stop. Keep screen capture and Accessibility behind the Android owner consent/settings flows. Fix build errors without removing security checks or claiming raw ADB/root access. Run Android unit tests and assemble a debug APK. Report any functions that still need physical two-phone and cross-network tests.

## 6. Release test checklist

- Anonymous Firebase Authentication succeeds on both physical phones.
- Cloud Run verifies both the Firebase ID token and Android Keystore nonce signature.
- A device identity cannot be rebound to a different Firebase UID or Keystore public key.
- Pairing codes expire after five minutes and are consumed once, including under simultaneous requests.
- A receiver rejection creates no active control session.
- The server rejects commands outside the receiver-approved scopes.
- MediaProjection starts, stops, and handles revocation on supported Android versions.
- Accessibility gestures are tested on different display sizes and rotations.
- Live WebRTC video works on the same Wi-Fi, separate Wi-Fi, and mobile data; TURN is verified on restrictive networks.
- Emergency stop ends the session on both endpoints.
- The release APK installs and upgrades on the actual target phones with the intended signing key.

A source-code change or successful compilation is not proof of end-to-end remote control. Physical-device and network tests are release gates.
