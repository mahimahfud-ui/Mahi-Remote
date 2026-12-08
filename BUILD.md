# Mahi Remote — Build and Deployment Guide

## Prerequisites

| Component | Requirement |
|---|---|
| Android app | JDK 17+, Android SDK 36, Gradle 9.3.1 (as used by CI) |
| Backend | Node.js 22+, npm |
| Firebase | Firebase Authentication (Anonymous), Cloud Firestore |
| Cloud backend | Google Cloud Run + runtime service account |
| Optional media relay | Coturn TURN service |
| Windows prototype | .NET 10 SDK on Windows |

## Google AI Studio Android build

1. Import the GitHub repository in Google AI Studio Build mode as an Android/Kotlin project.
2. Connect the Firebase project used by all receiver/controller phones.
3. Register app package com.aistudio.mahiremote.bqpjku.
4. Enable Firebase Authentication → Anonymous.
5. Create Firestore and deploy firestore.rules and firestore.indexes.json.
6. Put the exact Firebase project's google-services.json at app/google-services.json.
7. Set the Cloud Run HTTPS signaling URL in the app's Backend Settings.
8. Build the Android debug APK in AI Studio and test it on two physical devices before producing the signed release APK.

Do not commit google-services.json, service-account JSON, private keys, keystores, or .env files. The APK cannot authenticate to Firebase until the correct app config is supplied and anonymous sign-in is enabled.

## Android command-line build

From the repository root:

~~~bash
gradle :app:testDebugUnitTest
gradle :app:assembleDebug
~~~

The debug APK is normally written to:

app/build/outputs/apk/debug/app-debug.apk

The GitHub Actions workflow installs Gradle 9.3.1 directly because the current repository contains wrapper properties but does not currently contain the Gradle wrapper launch scripts/JAR.

## Backend local build

Use Node.js 22 or later:

~~~bash
cd backend
npm install
npm run build
npm test
npm start
~~~

For local Firebase Admin credentials, authenticate with:

~~~bash
gcloud auth application-default login
~~~

Set FIREBASE_PROJECT_ID in an untracked local .env. In production, use a Cloud Run service account with roles/datastore.user and Application Default Credentials. Never distribute a service-account private key to Android clients.

## Firestore rules deployment

From the repository root, after selecting the correct Firebase project:

~~~bash
firebase use YOUR_PROJECT_ID
firebase deploy --only firestore:rules,firestore:indexes
~~~

The included rules deny all direct client reads/writes. Backend Firebase Admin SDK calls use the Cloud Run service account and bypass client rules.

## Cloud Run deployment

Enable the Cloud Run, Cloud Build, Artifact Registry, Firestore and Secret Manager APIs. Create a dedicated service account and grant only the Firestore role it needs. Deploy from the repository root:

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

Store admin/JWT/TURN/Live UI signing secrets in Secret Manager. Configure TURN and Live UI signing key variables separately. Do not reuse the old Live UI signing key that appeared in Git history.

**Keep max-instances at 1 for now.** Active pairing/session routing remains process-local, so multiple instances cannot reliably route a live pair. Firestore persists device, pairing and session records, not the in-memory WebSocket map.

The app uses HTTPS for API calls and WSS for /ws. After deployment, enter the Cloud Run HTTPS service URL in Android Backend Settings.

## Windows controller prototype

On Windows with .NET 10 SDK:

~~~powershell
dotnet restore windows-controller/MahiRemote.sln
dotnet build windows-controller/MahiRemote.sln -c Release
~~~

The WPF native WebRTC viewer and signed challenge-response authentication are incomplete. For Windows-to-Android sessions, use the browser controller until the WPF path is implemented and tested.

## Release acceptance tests

- Anonymous Firebase sign-in and backend ID-token verification on two devices.
- Android Keystore challenge-response and device-key continuity.
- Firestore persistence and transactional one-time pairing-code consumption.
- Receiver approval/rejection and server-side approved-scope enforcement.
- MediaProjection permission grant, stop and revocation.
- Accessibility manual enablement and remote gesture tests.
- WebRTC screen stream on same Wi-Fi, separate Wi-Fi and mobile data.
- TURN relay validation on restrictive NAT networks.
- Emergency disconnect and session cleanup.
- Signed release APK installation and in-place upgrade continuity.

Compilation alone is not release acceptance. Physical-device and network testing are required.
