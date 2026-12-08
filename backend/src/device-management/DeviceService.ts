import { firestore, firestoreFieldValue } from '../firebase/FirebaseAdmin';

export interface RegisteredDevice {
  deviceId: string;
  deviceName: string;
  fingerprint: string;
  publicKey?: string;
  firebaseUid?: string;
  isOnline: boolean;
  lastSeen: number;
}

export interface PairingCodeRecord {
  code: string;
  deviceId: string;
  expiresAt: number;
}

export class DeviceService {
  private static devices = new Map<string, RegisteredDevice>();
  private static pairingCodes = new Map<string, PairingCodeRecord>();
  private static activeSessions = new Map<string, { deviceId: string; operatorFingerprint: string; startedAt: number }>();

  private static getDb() {
    if (!firestore && process.env.NODE_ENV === 'production') {
      throw new Error('Firebase Firestore is required in production. Set FIREBASE_PROJECT_ID and attach a Cloud Run service account.');
    }
    return firestore;
  }

  public static async registerDevice(
    deviceId: string,
    deviceName: string,
    fingerprint: string,
    publicKey: string = fingerprint,
    firebaseUid?: string
  ): Promise<RegisteredDevice> {
    const dev: RegisteredDevice = {
      deviceId,
      deviceName,
      fingerprint,
      publicKey,
      firebaseUid,
      isOnline: true,
      lastSeen: Date.now(),
    };
    this.devices.set(deviceId, dev);

    const db = this.getDb();
    if (db) {
      await db.collection('devices').doc(deviceId).set({
        deviceId,
        deviceName,
        fingerprint,
        publicKey,
        firebaseUid: firebaseUid || null,
        isOnline: true,
        lastSeenAt: firestoreFieldValue.serverTimestamp(),
        updatedAt: firestoreFieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return dev;
  }

  public static async authenticateDeviceIdentity(
    deviceId: string,
    deviceName: string,
    fingerprint: string,
    publicKey: string,
    firebaseUid?: string | null
  ): Promise<boolean> {
    const db = this.getDb();
    const cached = this.devices.get(deviceId);

    if (cached) {
      if (cached.fingerprint !== fingerprint ||
          (cached.publicKey && cached.publicKey !== publicKey) ||
          (cached.firebaseUid && firebaseUid && cached.firebaseUid !== firebaseUid)) {
        return false;
      }
    }

    if (db) {
      const deviceRef = db.collection('devices').doc(deviceId);
      return db.runTransaction(async (transaction) => {
        const existing = await transaction.get(deviceRef);
        if (existing.exists) {
          const row = existing.data() || {};
          if (row.fingerprint !== fingerprint ||
              row.publicKey !== publicKey ||
              (row.firebaseUid && firebaseUid && row.firebaseUid !== firebaseUid)) {
            return false;
          }
        }
        transaction.set(deviceRef, {
          deviceId,
          deviceName,
          fingerprint,
          publicKey,
          firebaseUid: firebaseUid || null,
          isOnline: true,
          lastSeenAt: firestoreFieldValue.serverTimestamp(),
          updatedAt: firestoreFieldValue.serverTimestamp(),
        }, { merge: true });
        return true;
      });
    }

    this.devices.set(deviceId, {
      deviceId,
      deviceName,
      fingerprint,
      publicKey,
      firebaseUid: firebaseUid || undefined,
      isOnline: true,
      lastSeen: Date.now(),
    });
    return true;
  }

  public static async storePairingCode(deviceId: string, code: string, expiresAt: number): Promise<void> {
    const db = this.getDb();
    if (db) {
      // A refreshed invitation invalidates older code documents atomically.
      // Check for a rare six-digit collision with another device before writing.
      const codes = db.collection('pairingCodes');
      const newCodeRef = codes.doc(code);
      await db.runTransaction(async (transaction) => {
        const previousCodes = await transaction.get(codes.where('deviceId', '==', deviceId));
        const existingCode = await transaction.get(newCodeRef);
        if (existingCode.exists && existingCode.get('deviceId') !== deviceId) {
          throw new Error('Pairing code collision; generate a new invitation');
        }

        for (const previous of previousCodes.docs) {
          if (previous.id !== code) transaction.delete(previous.ref);
        }

        transaction.set(newCodeRef, {
          code,
          deviceId,
          expiresAt,
          isConsumed: false,
          createdAt: firestoreFieldValue.serverTimestamp(),
        });
      });
      return;
    }

    // Test/development fallback mirrors the single-active-code behavior.
    for (const [previousCode, record] of this.pairingCodes.entries()) {
      if (record.deviceId === deviceId) this.pairingCodes.delete(previousCode);
    }
    this.pairingCodes.set(code, { code, deviceId, expiresAt });
  }

  public static async peekPairingCode(code: string): Promise<string | null> {
    const db = this.getDb();
    if (db) {
      const snapshot = await db.collection('pairingCodes').doc(code).get();
      if (!snapshot.exists) return null;
      const record = snapshot.data() || {};
      if (record.isConsumed === true || Number(record.expiresAt) <= Date.now()) return null;
      return String(record.deviceId || '') || null;
    }

    const record = this.pairingCodes.get(code);
    if (!record || Date.now() > record.expiresAt) {
      this.pairingCodes.delete(code);
      return null;
    }
    return record.deviceId;
  }

  public static async validateAndConsumePairingCode(code: string): Promise<string | null> {
    const db = this.getDb();
    if (db) {
      const codeRef = db.collection('pairingCodes').doc(code);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(codeRef);
        if (!snapshot.exists) return null;
        const record = snapshot.data() || {};
        if (record.isConsumed === true || Number(record.expiresAt) <= Date.now()) return null;
        // Delete atomically so the same code cannot be replayed and consumed
        // code documents do not accumulate indefinitely.
        transaction.delete(codeRef);
        return String(record.deviceId || '') || null;
      });
    }

    const record = this.pairingCodes.get(code);
    if (!record || Date.now() > record.expiresAt) {
      this.pairingCodes.delete(code);
      return null;
    }
    this.pairingCodes.delete(code);
    return record.deviceId;
  }

  public static async markDeviceOffline(deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId);
    if (device) {
      this.devices.set(deviceId, { ...device, isOnline: false, lastSeen: Date.now() });
    }
    const db = this.getDb();
    if (db) {
      await db.collection('devices').doc(deviceId).set({
        isOnline: false,
        lastSeenAt: firestoreFieldValue.serverTimestamp(),
        updatedAt: firestoreFieldValue.serverTimestamp(),
      }, { merge: true });
    }
  }

  public static getDevice(deviceId: string): RegisteredDevice | undefined {
    return this.devices.get(deviceId);
  }

  public static listDevices(): RegisteredDevice[] {
    return Array.from(this.devices.values());
  }

  public static async startSession(sessionId: string, deviceId: string, operatorFingerprint: string): Promise<void> {
    this.activeSessions.set(sessionId, { deviceId, operatorFingerprint, startedAt: Date.now() });
    const db = this.getDb();
    if (db) {
      await db.collection('supportSessions').doc(sessionId).set({
        sessionId,
        deviceId,
        operatorFingerprint,
        status: 'ACTIVE',
        startedAt: firestoreFieldValue.serverTimestamp(),
      }, { merge: true });
    }
  }

  public static async endSession(sessionId: string): Promise<boolean> {
    const existed = this.activeSessions.delete(sessionId);
    const db = this.getDb();
    if (db) {
      await db.collection('supportSessions').doc(sessionId).set({
        status: 'TERMINATED',
        endedAt: firestoreFieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return existed;
  }
}
