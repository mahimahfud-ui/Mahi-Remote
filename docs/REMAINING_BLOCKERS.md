# Mahi Remote — Firebase Migration Status and Remaining Blockers

**Review scope:** Firebase migration branch source review and GitHub Actions. The migration changes source architecture but does not certify physical-device behavior. Do not treat a successful compile as proof of screen streaming or remote control.

## Firebase migration

Implemented on branch feature/firebase-remote-control:
- Android Firebase Authentication anonymous sign-in before opening the signaling WebSocket.
- Firebase ID token sent as a bearer token.
- Backend Firebase Admin verifies the token and checks revocation.
- Android Keystore ECDSA challenge-response remains a separate device-identity check.
- Firestore stores device public-key/fingerprint/Firebase UID bindings, one-time pairing-code records and support-session records.
- Pairing-code consumption uses a Firestore transaction.
- Firestore client rules deny all direct reads/writes; backend Admin SDK uses Cloud Run Application Default Credentials.
- Node backend runtime updated to Node 22 and Firebase Admin SDK.
- Firebase/Google AI Studio setup guide added at docs/FIREBASE_BACKEND_SETUP.md.

Still required from the project owner:
- Connect the real Firebase project in Google AI Studio.
- Enable Firebase Authentication Anonymous provider.
- Supply the matching app/google-services.json for Android package com.aistudio.mahiremote.bqpjku.
- Create Firestore and deploy firestore.rules / firestore.indexes.json.
- Deploy backend/ to Cloud Run, configure FIREBASE_PROJECT_ID, and grant the Cloud Run service account roles/datastore.user.
- Configure Cloud Run HTTPS URL in Android Backend Settings.
- Configure TURN and new Live UI signing secrets through Secret Manager.

No real Firebase project identifier, Android google-services.json, service-account identity, or Cloud Run URL was supplied during this review. Consequently the Firebase backend has not been deployed and an installable production APK has not been generated here.

## Android → Android

Present in source:
- Android Keystore device identity and signed WebSocket nonce challenge.
- One-time pairing code and receiver approval/rejection.
- Receiver-approved scope checks in the signaling backend.
- MediaProjection foreground service and ScreenCapturerAndroid WebRTC video sender.
- Android controller viewer and remote input handlers.
- AccessibilityService dispatch for taps, double taps, long presses, swipes, navigation and editable text fields.
- Emergency disconnect and screen-sharing stop behavior.

Still requires physical testing:
- Install both phones and verify role switching/pairing.
- Confirm Android Keystore identity continuity after app restart/update.
- Verify MediaProjection prompt, foreground notification, stop/revocation, orientation and background lifecycle.
- Check real video frames and status/navigation bars.
- Test remote gestures, text entry, coordinate scaling and navigation on different display sizes.
- Test reconnect and cleanup after network changes and repeated sessions.

## Browser → Android

Present in source:
- Browser WebSocket pairing, receiver approval and WebRTC viewer.
- Browser pointer-to-display coordinate mapping.
- Session-scoped browser commands.

Still requires physical testing:
- Browser and Android on same Wi-Fi.
- Browser on separate network and Android on cellular/Wi-Fi.
- Real video, autoplay/full-screen, rotation, touch accuracy and recovery.

## Windows WPF controller

**Prototype only.** Native WPF PeerConnection, decode/render frame pipeline, and signed operator challenge-response authentication remain incomplete. Use the browser controller from Windows for the currently implemented desktop-to-Android path.

## Known technical blockers

1. **TURN deployment and verification:** Android sender and controller now fetch the backend `/api/v1/ice-servers` response and pass the returned ICE list into PeerConnection. The backend returns STUN by default and issues 12-hour HMAC TURN credentials when `TURN_SHARED_SECRET` and `TURN_DOMAIN` are configured. Remaining work is to deploy Coturn, verify UDP/TCP reachability, confirm relay candidates are actually selected on restrictive carrier networks, and measure recovery/latency on physical devices. STUN fallback alone is not sufficient to claim reliable carrier/symmetric-NAT support.
2. **Live telemetry:** UI must not invent FPS, bitrate, RTT, or packet loss. Actual RTCP statistics collection is still needed.
3. **Single Cloud Run instance and process-local throttles:** active pending/approved pair routing and pairing-attempt counters remain process-local in SignalingHub/AuthService. The backend now applies a 10-attempt-per-connection limit plus a 60-attempt global limit per 5-minute process window. Keep max-instances=1 until live session routing and rate-limit state move into shared state. Firestore persists device/pairing/session records but does not share the active WebSocket map.
4. **Legacy database records:** the Firebase backend does not automatically migrate old PostgreSQL records. Devices with legacy public-key/fingerprint placeholders may need owner-verified re-enrolment.
5. **Release signing key:** a Live UI private key was present in repository history. Treat it as compromised. Generate a new ECDSA P-256 key pair, configure new secrets, inject the matching public key into the Android build, and coordinate a history rewrite after backup. Never reuse the old key.
6. **Native APK OTA:** the historical placeholder APK was not installable and was removed. The current OtaService stores APKs under `backend/data/apk` on the container filesystem; this is not durable storage for Cloud Run redeployments/restarts. Move binaries and metadata to durable object storage (for example, Cloud Storage) before enabling production OTA. The upload API currently validates ZIP structure and accepts package/signing fingerprint metadata from the admin request; it does not independently inspect the APK manifest or cryptographically verify the signer in the backend. Verify package ID and signer in a controlled release pipeline and rely on Android's package installer signer-continuity checks before rollout.
7. **Browser identity:** browser controller identity is ephemeral; it does not have the Android Keystore identity proof. Keep pairing codes rate-limited and never bypass receiver approval.
8. **TURN secret cleanup:** an older public browser bundle contained a hard-coded TURN credential literal. The Firebase feature branch now removes it and fetches short-lived credentials from the backend with no-store caching. The default `main` branch still contains the old bundle until this PR is merged. If that credential or an equivalent value was ever configured on a live Coturn server, rotate the Coturn shared secret before deployment.

## Android platform boundaries

This is an ordinary APK, not scrcpy/ADB running over a privileged host connection. It cannot silently grant MediaProjection or Accessibility, silently approve Android system dialogs, bypass secure PIN/biometric lock screens, capture FLAG_SECURE surfaces, access other apps' private /data/data storage, or obtain raw shell/root privileges without separately provisioned device-owner/root access.

Supported remote operations are those exposed through Android's public APIs and explicitly approved scopes. Some actions (such as uninstalling apps or changing protected settings) must open Android's own confirmation/settings screen.

## Build and CI status

GitHub Actions jobs:
- Backend TypeScript build + security/integration tests.
- Android unit tests + debug APK assembly.
- Windows WPF build.

The Firebase migration branch requires all three jobs to pass. CI is not a substitute for physical-device tests, TURN verification, or an actual release signing/install test.

## Release acceptance checklist

| Scenario | Expected result | Current evidence |
|---|---|---|
| Firebase anonymous sign-in | Each phone obtains an ID token | Source implemented; Firebase project config still required |
| Firebase backend auth | Token and Android Keystore proof both verify | Source implemented; deployment test pending |
| Device key binding | Changed key / UID is rejected | Source implemented; Firestore runtime test pending |
| Pairing code | One use, five-minute expiry | Source implemented; CI + Firebase runtime verification pending |
| Receiver rejection | No active pair/control channel | Existing integration coverage; physical retest pending |
| Scope enforcement | Unapproved input/file/diagnostic command rejected | Existing source tests; physical retest pending |
| Screen capture | Real frames, stop and revocation work | Physical test pending |
| Accessibility | Gestures/text work after owner enables service | Physical test pending |
| WebRTC | LAN and mobile data, TURN fallback | Physical/network test pending |
| Emergency stop | Both peers leave the session | Physical test pending |
| OTA | Genuine APK and signer continuity verified | No production APK yet |

## Next engineering steps

1. Complete the GitHub Actions run for feature/firebase-remote-control and fix any remaining compile/test errors.
2. Connect Firebase in AI Studio and add the project-specific Android config.
3. Deploy Cloud Run, configure Secret Manager, and validate Firebase Admin permissions.
4. Set the Cloud Run URL in app Backend Settings.
5. Provision Coturn and complete Android sender/controller cross-network tests, confirming relay candidate selection and session recovery.
6. Test Android-to-Android and browser-to-Android on real phones.
7. Rotate and purge the compromised Live UI signing key.
8. Produce and sign a real release APK from Google AI Studio and verify installation/upgrade on target devices.
