# Mahi Remote — Google AI Studio Import & Build Handoff

This guide is for importing the Android receiver/controller from the **Firebase migration branch** into Google AI Studio without losing the existing security, pairing, or remote-session architecture.

## Exact source to import

- Repository: `mahimahfud-ui/Mahi-Remote`
- Branch: `feature/firebase-remote-control`
- Import the **latest head** of `feature/firebase-remote-control`; this branch has received additional pairing, release-validation, TURN-secret and test fixes since the initial UI commit.
- Android module: `:app`
- Application ID: `com.aistudio.mahiremote.bqpjku`
- Main entry point: `app/src/main/java/com/example/MainActivity.kt`

Do not import `main` for this Firebase migration/UI work. Do not merge the draft pull request merely to use AI Studio.

## Import workflow

1. Open [Google AI Studio Build](https://aistudio.google.com/apps).
2. Choose **Android** in the platform picker. Do not start a Web app.
3. Use the Add files (+) action and choose **Import from GitHub** if it is available for the Android workspace.
4. Select `mahimahfud-ui/Mahi-Remote`, then select `feature/firebase-remote-control`.
5. Confirm that the imported app's application ID is `com.aistudio.mahiremote.bqpjku` and that the source includes `:app`, `settings.gradle.kts`, and `gradle/libs.versions.toml`.
6. Do not publish to Play Store or deploy anything until the Firebase project, backend, secrets, and real-device tests are complete.

If the GitHub import action is only available in Web mode, or AI Studio refuses this existing Gradle project, stop. Do not create a web rewrite. Download the branch source as ZIP and open it in Android Studio instead.

## Compatibility review

The current Android project has one Gradle module (`:app`), a single `MainActivity`, and Kotlin/Jetpack Compose UI. That matches the documented single-module, single-activity Compose shape of AI Studio's Android workflow.

The repository also contains a separate Node.js backend and an experimental Windows WPF controller. These are not Android modules:
- Keep `backend/` as a separate Cloud Run signaling service.
- Do not attempt to run the Node backend inside the Android APK.
- The Windows controller remains experimental; browser-to-Android is the supported desktop path for now.
- The Android app uses `io.getstream:stream-webrtc-android`. Verify that AI Studio's build environment accepts the AAR and its packaged native WebRTC libraries. Do not remove WebRTC or replace it with a fake preview to make a compile pass.

## Required Firebase configuration

The repository intentionally does not contain a Firebase project configuration or service-account private key.

Before runtime testing:
1. Connect the one Firebase project intended for all Mahi Remote devices.
2. Register an Android app with the exact application ID `com.aistudio.mahiremote.bqpjku`.
3. Enable **Firebase Authentication → Anonymous** sign-in.
4. Download the matching `google-services.json` and place it at `app/google-services.json` in the imported workspace. Never use a file from a different Firebase project.
5. Create Firestore and deploy `firestore.rules` and `firestore.indexes.json`.
6. Confirm backend service-account access to Firestore using `roles/datastore.user`.

Do not put a service-account JSON, private signing key, TURN shared secret, JWT secret, admin API key, or keystore into Android source, the APK, or Git history. Use Google Cloud Secret Manager for backend secrets.

## Backend is intentionally separate

The Android client obtains a Firebase ID token and sends it to the Node.js signaling API. Cloud Run verifies the token and the Android Keystore challenge-response. Firestore persists device identity, pairing-code, and session records. Persistent WebSocket signaling remains on Cloud Run; WebRTC carries the screen video.

Deploy from `backend/` with Node.js 22 or later. Keep Cloud Run `max-instances=1` until active WebSocket session routing is moved out of process memory.

Required backend configuration:
- `FIREBASE_PROJECT_ID`
- `ADMIN_API_KEY` (Secret Manager)
- `JWT_SECRET` (Secret Manager)
- TURN and Live UI signing secrets as configured by the deployment
- Runtime service account with Firestore access

After deployment, enter the Cloud Run HTTPS base URL in the app's **Backend Settings**. Do not use a placeholder or sample hostname.

## Build and test gates

Ask the Android agent to:
- Preserve the existing project and UI; make targeted fixes only.
- Preserve Firebase anonymous authentication and ID-token verification.
- Preserve Android Keystore device identity and nonce challenge-response.
- Preserve receiver-approved one-time pairing codes and per-session scope checks.
- Preserve MediaProjection foreground service, WebRTC screen sender/viewer, AccessibilityService input, file allowlist, audit log, and emergency stop.
- Keep MediaProjection and Accessibility behind the Android owner's explicit consent/settings flows.
- Run `gradle :app:testDebugUnitTest :app:assembleDebug --no-daemon`.
- Report exact compiler/test errors and the generated APK path.

A successful compile is not a release sign-off. Test on two physical Android phones:
- Anonymous sign-in and backend authentication.
- Pairing approval, rejection, expiry, replay protection, and reconnect.
- MediaProjection consent, foreground notification, orientation, and stop/revocation.
- Real WebRTC frames on Wi-Fi and mobile data, including TURN fallback.
- Accessibility gestures and text entry after the receiver owner manually enables the service.
- Emergency stop and session cleanup.

Do not fabricate FPS, bitrate, RTT, or packet-loss metrics. Do not state that the app provides raw ADB/root access, silent permission grants, secure-lock bypass, or access to other apps' private data.

## Agent prompt

Paste this into the AI Studio Android agent after the branch is imported and the correct Firebase project is connected:

> Continue this existing Mahi Remote native Kotlin/Jetpack Compose Android project. Do not regenerate it as a web app, do not create a replacement prototype, and do not remove working screens or remote-control services. Preserve applicationId `com.aistudio.mahiremote.bqpjku`. First inspect the complete project and report the current build state. Use only the matching Firebase project configuration supplied in this workspace. Preserve anonymous Firebase Authentication, Firebase ID-token backend verification, Android Keystore ECDSA device identity and nonce challenge-response, Cloud Firestore-backed one-time pairing, receiver approval and scope enforcement. Keep the Node.js signaling service as a separate Cloud Run backend; never put service-account credentials or server secrets in the APK. Preserve MediaProjection foreground capture, WebRTC video, AccessibilityService gesture dispatch, file allowlist, audit log, emergency disconnect, and explicit Android owner consent. Check compatibility of the existing Stream WebRTC AAR; do not delete or mock it. Fix actual compile/test errors with minimal changes, run Android unit tests and assemble a debug APK. Report exact files changed, commands/results, remaining Firebase/Cloud Run configuration, and physical-device tests still required. Do not publish or deploy.
