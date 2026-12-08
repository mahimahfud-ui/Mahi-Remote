# Mahi Remote

Mahi Remote is a consent-based Android remote-support application built with Kotlin, Jetpack Compose, MediaProjection, Android AccessibilityService, and WebRTC.

## Supported controller paths

- **Android → Android:** one handset can request a scoped support session with another Android handset.
- **Browser → Android:** a desktop/mobile browser can pair with an Android receiver and view its WebRTC screen stream.
- **Windows WPF:** experimental controller shell only. Its native WebRTC receiver/authentication path is not complete; use the browser controller from Windows for now.

## Current source architecture

~~~text
Android receiver / controller
  ├─ Firebase Authentication (anonymous client identity)
  ├─ Android Keystore ECDSA device identity
  ├─ receiver-approved one-time pairing
  ├─ MediaProjection foreground screen capture
  ├─ WebRTC video + ICE signaling
  └─ AccessibilityService touch / navigation actions

Firebase / Google Cloud
  ├─ Firebase Authentication — ID tokens
  ├─ Cloud Firestore — device identity, pairing-code and session records
  ├─ Cloud Run — HTTPS API + persistent WebSocket signaling
  └─ Coturn — optional TURN relay for restrictive networks
~~~

The backend verifies the Firebase ID token and the Android Keystore challenge-response before registering an Android device. Firestore client rules deny direct reads and writes; backend access uses Firebase Admin and a Cloud Run runtime service account.

## Current implementation and verification boundaries

| Area | Source status | Still required |
|---|---|---|
| Firebase Auth | Android anonymous sign-in + ID-token WebSocket header added. | Connect the real Firebase project, enable anonymous sign-in and test with actual app config. |
| Firestore | Device identities, pairing codes and support-session records use Firestore in the backend. | Deploy rules and test Cloud Run service-account permissions. |
| Device identity | Android Keystore ECDSA challenge-response remains in place. Firebase UID is bound to the device record. | Test key continuity and re-enrol devices whose old backend records used legacy key data. |
| Pairing | One-time code, owner approval/rejection and server-side scope gate are implemented. Pairing-code consumption uses a Firestore transaction. | Run concurrent, expired, rejected, offline and replay tests on real devices. |
| Android screen sender | MediaProjection foreground service + native WebRTC video sender are present. | Verify frames, orientation, system bars, background lifecycle and revocation on phones. |
| Android remote input | AccessibilityService gesture, navigation and editable-field input handlers are present. | Owner must manually enable the service; validate scaling and actions on multiple display sizes. |
| Android WebRTC | Android sender and controller fetch the backend ICE-server list, including short-lived TURN credentials when configured. | Provision the Coturn service and verify relay candidates/cross-carrier NAT on physical networks. |
| Browser controller | Browser WebSocket pairing and RTCPeerConnection viewer are present. | Test real video and input delivery on LAN and remote networks. |
| Telemetry | ICE state is used for connection state. Unknown performance metrics are not fabricated. | Add RTCP stats collection before publishing FPS/bitrate/RTT numbers. |
| Windows WPF | UI/signaling prototype exists. | Native WebRTC decode/rendering and signed controller authentication are incomplete. |
| APK release | Android project and CI APK assembly are configured. No verified release APK is stored in this repository. | Build in Google AI Studio with the matching google-services.json and release signing configuration, then test installation and upgrades. |

## Google AI Studio + Firebase setup

Read **docs/AI_STUDIO_IMPORT_GUIDE.md** first for the exact repository/branch import steps and compatibility checks, then read **docs/FIREBASE_BACKEND_SETUP.md** for Firebase and Cloud Run configuration.

Important setup requirements:

1. Import this repository as an **Android/Kotlin** project in Google AI Studio.
2. Connect one Firebase project shared by the participating phones.
3. Register Android package com.aistudio.mahiremote.bqpjku.
4. Enable Firebase Authentication **Anonymous** sign-in.
5. Add the matching app/google-services.json locally/in AI Studio.
6. Create Firestore and deploy firestore.rules and firestore.indexes.json.
7. Deploy backend/ to Cloud Run with FIREBASE_PROJECT_ID and a runtime service account granted roles/datastore.user.
8. Set the Cloud Run HTTPS base URL in the app's Backend Settings.

The Firebase Auth config and Cloud Run deployment are project-specific. The repository intentionally contains no Firebase service-account key or real project credentials.

## Local backend build

Use Node.js 22 or later:

~~~bash
cd backend
npm install
npm run build
npm test
npm start
~~~

For local Firebase Admin access, use Application Default Credentials:

~~~bash
gcloud auth application-default login
~~~

Keep .env, service-account JSON, private PEM, keystore, and signing passwords out of Git.

## Android permissions and safety limits

Mahi Remote uses public Android APIs and explicit owner consent. The receiver must accept the MediaProjection system prompt to share its screen and manually enable Mahi Remote Input Service in Android Accessibility settings to permit remote gestures.

A normal APK cannot obtain raw ADB/root privileges, silently enable Accessibility or screen capture, bypass a secure lock screen, capture FLAG_SECURE surfaces, read other apps' private /data/data directories, or silently change protected system settings. Some operations (for example uninstall) trigger Android's own confirmation UI.

For emergency stop, stop screen sharing on the receiver or use the in-app emergency disconnect. The backend only forwards control messages over a receiver-approved active pair and only for scopes approved by the receiver.

## Backend scaling boundary

Pending requests and active live WebSocket routes are still process-local. Keep Cloud Run max-instances=1 until shared session routing is implemented. Firestore persists device identity, pairing code and session records, but it does not yet replace the live in-memory pair routing map.

## Security key rotation

A Live UI release private key was exposed in repository history. Treat it as compromised. Generate a new key pair before enabling signed Live UI publication, configure the new keys in deployment secrets, and inject the matching public key in the Android build. Purge the old private key from Git history with collaborator coordination; deleting the file from the latest commit is not enough.

## CI and release truth

GitHub Actions runs backend build/tests, Android unit tests/debug APK assembly, and the Windows WPF build. A workflow definition or a successful compile does not prove the app works end-to-end. Two-phone, browser-to-phone, TURN/network, permission, and upgrade tests remain release gates.

See:
- **docs/FIREBASE_BACKEND_SETUP.md** — Firebase, Cloud Run and AI Studio setup
- **docs/REMAINING_BLOCKERS.md** — engineering and physical-device verification backlog
- **docs/ANDROID_API_LIMITATIONS.md** — supported APIs and Android platform restrictions
