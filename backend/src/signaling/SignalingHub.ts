import { WebSocket, WebSocketServer } from 'ws';
import crypto from 'crypto';
import { DeviceService } from '../device-management/DeviceService';
import { AuthService } from '../authentication/AuthService';
import { UiReleaseService } from '../release-management/UiReleaseService';
import { isFirebaseBackendConfigured, verifyFirebaseIdToken } from '../firebase/FirebaseAdmin';

type ClientRole = 'CONTROLLER' | 'RECEIVER' | 'WINDOWS';

interface ClientConnection {
  ws: WebSocket;
  id: string;
  type: ClientRole;
  fingerprint: string;
}

interface PairRecord {
  controllerId: string;
  receiverId: string;
  createdAt: number;
  requestedScopes: string[];
  approvedScopes: string[];
  sessionId?: string;
}

interface PendingDeviceAuth {
  deviceId: string;
  deviceName: string;
  fingerprint: string;
  publicKeyBase64: string;
  nonce: string;
  role: ClientRole;
  firebaseIdToken: string;
}

const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const PAIRING_RATE_LIMIT = 10;
const PAIRING_GLOBAL_RATE_LIMIT = 60;
const PAIRING_RATE_WINDOW_MS = 5 * 60 * 1000;

export class SignalingHub {
  private clients = new Map<string, ClientConnection>();
  private pendingDeviceAuth = new Map<WebSocket, PendingDeviceAuth>();
  private pendingPairs = new Map<string, PairRecord>();
  private activePairs = new Map<string, PairRecord>();

  constructor(private wss: WebSocketServer) {
    this.init();
    UiReleaseService.setUpdateBroadcaster((release) => this.broadcastUiUpdate(release));
  }

  private normalizeRequestedScopes(value: unknown): string[] {
    const allowed = new Set(['Screen Mirroring', 'Remote Interaction', 'File Transfer', 'Diagnostics']);
    if (!Array.isArray(value)) return ['Screen Mirroring', 'Remote Interaction'];
    const scopes = [...new Set(value.map((item) => String(item)).filter((item) => allowed.has(item)))];
    return scopes.length ? scopes : ['Screen Mirroring'];
  }

  private requiredScopeForMessage(type: string): string | null {
    switch (type) {
      case 'SDP_OFFER':
      case 'SDP_ANSWER':
      case 'ICE_CANDIDATE':
      case 'DISPLAY_INFO':
      case 'RESOLUTION_SYNC':
        return 'Screen Mirroring';
      case 'INPUT_EVENT':
      case 'APP_COMMAND':
      case 'APP_LIST_RESPONSE':
        return 'Remote Interaction';
      case 'FILE_COMMAND':
      case 'FILE_LIST_RESPONSE':
      case 'FILE_CHUNK_RESPONSE':
        return 'File Transfer';
      case 'DIAGNOSTICS_RUN':
      case 'DIAGNOSTICS_RESULT':
        return 'Diagnostics';
      default:
        return null;
    }
  }

  private pairKey(controllerId: string, receiverId: string): string {
    return [controllerId, receiverId].sort().join('::');
  }

  private send(client: ClientConnection | undefined, payload: Record<string, unknown>): void {
    if (client?.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(payload));
    }
  }

  private getActivePair(senderId: string, requestedPeerId?: string): PairRecord | undefined {
    for (const pair of this.activePairs.values()) {
      const peerId = pair.controllerId === senderId ? pair.receiverId :
        pair.receiverId === senderId ? pair.controllerId : undefined;
      if (peerId && (!requestedPeerId || requestedPeerId === peerId)) return pair;
    }
    return undefined;
  }

  private removePair(pair: PairRecord, reason: string): void {
    const key = this.pairKey(pair.controllerId, pair.receiverId);
    this.pendingPairs.delete(key);
    this.activePairs.delete(key);
    if (pair.sessionId) {
      void DeviceService.endSession(pair.sessionId).catch((error) => {
        console.warn('[SignalingHub] Could not persist session termination:', error);
      });
    }
    const peerId = pair.controllerId;
    const otherId = pair.receiverId;
    this.send(this.clients.get(peerId), { type: 'SESSION_ENDED', peerId: otherId, reason, timestamp: Date.now() });
    this.send(this.clients.get(otherId), { type: 'SESSION_ENDED', peerId, reason, timestamp: Date.now() });
  }

  public broadcastUiUpdate(release: unknown): void {
    const payload = JSON.stringify({ type: 'UI_UPDATE_AVAILABLE', release, timestamp: Date.now() });
    for (const client of this.clients.values()) {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.send(payload);
    }
  }

  public broadcastAppUpdate(otaRelease: unknown): void {
    const payload = JSON.stringify({ type: 'APP_UPDATE_AVAILABLE', release: otaRelease, timestamp: Date.now() });
    for (const client of this.clients.values()) {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.send(payload);
    }
  }

  private attachClient(
    ws: WebSocket,
    clientId: string,
    clientType: ClientRole,
    fingerprint: string,
    welcomeType: 'SERVER_CONNECTED' | 'AUTH_OK'
  ): ClientConnection {
    const previous = this.clients.get(clientId);
    if (previous?.ws.readyState === WebSocket.OPEN) {
      this.send(previous, { type: 'CONNECTION_REPLACED', reason: 'A newer connection replaced this client' });
      previous.ws.close(4001, 'Connection replaced');
    }

    const client: ClientConnection = { ws, id: clientId, type: clientType, fingerprint };
    this.clients.set(clientId, client);
    this.send(client, { type: welcomeType, clientId, role: clientType, timestamp: Date.now() });
    return client;
  }

  private async authenticateDeviceSocket(
    ws: WebSocket,
    pending: PendingDeviceAuth,
    message: any
  ): Promise<void> {
    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
    const signature = String(payload.signature || message.signature || '');
    try {
      const keyDer = Buffer.from(pending.publicKeyBase64, 'base64');
      if (!signature || keyDer.length < 64 || keyDer.length > 2048) {
        throw new Error('Missing or invalid device key/signature');
      }
      const publicKeyPem = crypto.createPublicKey({
        key: keyDer,
        format: 'der',
        type: 'spki',
      }).export({ type: 'spki', format: 'pem' }).toString();
      const digest = crypto.createHash('sha256').update(keyDer).digest('hex').toUpperCase();
      const calculatedFingerprint = (digest.match(/.{2}/g) || []).join(':').slice(0, 47);

      if (calculatedFingerprint !== pending.fingerprint ||
          !AuthService.verifyDeviceSignature(pending.nonce, signature, publicKeyPem)) {
        throw new Error('Device fingerprint or nonce signature did not verify');
      }

      const firebaseUid = pending.firebaseIdToken
        ? await verifyFirebaseIdToken(pending.firebaseIdToken)
        : null;
      if (isFirebaseBackendConfigured && !firebaseUid) {
        throw new Error('A verified Firebase Authentication account is required');
      }

      const trusted = await DeviceService.authenticateDeviceIdentity(
        pending.deviceId,
        pending.deviceName,
        pending.fingerprint,
        pending.publicKeyBase64,
        firebaseUid
      );
      if (!trusted) throw new Error('Device identity does not match the previously registered key');

      this.pendingDeviceAuth.delete(ws);
      const client = this.attachClient(
        ws,
        pending.deviceId,
        pending.role,
        pending.fingerprint,
        'AUTH_OK'
      );
      console.log(`[SignalingHub] Authenticated Android device: ${client.id} (${client.type})`);
    } catch (error: any) {
      this.pendingDeviceAuth.delete(ws);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'AUTH_ERROR',
          error: error?.message || 'Device authentication failed',
          timestamp: Date.now(),
        }));
        ws.close(1008, 'Device authentication failed');
      }
      console.warn('[SignalingHub] Rejected Android device authentication:', error?.message);
    }
  }

  private handleClientClose(clientId: string, ws: WebSocket, client: ClientConnection): void {
    if (this.clients.get(clientId)?.ws !== ws) return;
    this.clients.delete(clientId);
    if (client.type === 'RECEIVER') {
      void DeviceService.markDeviceOffline(clientId).catch((error) => {
        console.warn('[SignalingHub] Could not persist device offline state:', error);
      });
    }

    for (const pair of [...this.pendingPairs.values()]) {
      if (pair.controllerId === clientId || pair.receiverId === clientId) {
        const other = pair.controllerId === clientId ? pair.receiverId : pair.controllerId;
        this.pendingPairs.delete(this.pairKey(pair.controllerId, pair.receiverId));
        this.send(this.clients.get(other), { type: 'PAIR_ERROR', error: 'The other device disconnected during pairing' });
      }
    }
    for (const pair of [...this.activePairs.values()]) {
      if (pair.controllerId === clientId || pair.receiverId === clientId) {
        this.removePair(pair, 'A paired device disconnected');
      }
    }
  }

  private init(): void {
    this.wss.on('connection', (ws: WebSocket, req) => {
      const deviceId = req.headers['x-device-id'] as string | undefined;
      const operatorFingerprint = req.headers['x-operator-fingerprint'] as string | undefined;
      const requestedRole = String(req.headers['x-client-role'] || '').toUpperCase();

      let client: ClientConnection | undefined;
      if (deviceId) {
        if (!/^[A-Za-z0-9._:-]{3,128}$/.test(deviceId)) {
          ws.close(1008, 'Invalid device identity');
          return;
        }
        if (!AuthService.checkRateLimit(`device-auth:${req.socket.remoteAddress || 'unknown'}`, 20, 5 * 60 * 1000)) {
          ws.close(1013, 'Too many device authentication attempts');
          return;
        }
        const publicKeyBase64 = String(req.headers['x-device-public-key'] || '');
        const fingerprint = String(req.headers['x-device-fingerprint'] || '');
        const deviceName = String(req.headers['x-device-name'] || 'Android Phone').slice(0, 100);
        const authorization = String(req.headers.authorization || '');
        const firebaseIdToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
        if (isFirebaseBackendConfigured && !firebaseIdToken) {
          ws.close(1008, 'Firebase Authentication is required');
          return;
        }
        if (!publicKeyBase64 || !fingerprint) {
          ws.close(1008, 'Android device key is required');
          return;
        }
        const nonce = crypto.randomBytes(32).toString('base64url');
        const pending: PendingDeviceAuth = {
          deviceId,
          deviceName,
          fingerprint,
          publicKeyBase64,
          nonce,
          role: requestedRole === 'CONTROLLER' ? 'CONTROLLER' : 'RECEIVER',
          firebaseIdToken,
        };
        this.pendingDeviceAuth.set(ws, pending);
        ws.send(JSON.stringify({ type: 'AUTH_CHALLENGE', nonce, timestamp: Date.now() }));
      } else if (operatorFingerprint) {
        // WPF currently sends a self-asserted fingerprint header but has no
        // challenge-response proof. Reject it rather than treating the header
        // as an authenticated identity or allowing impersonation.
        ws.close(1008, 'Windows controller identity authentication is not implemented yet');
        return;
      } else {
        // Browser WebSocket APIs cannot set arbitrary headers. This ephemeral
        // controller can only receive access after owner-approved pairing.
        const clientId = `browser_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        client = this.attachClient(ws, clientId, 'CONTROLLER', '', 'SERVER_CONNECTED');
      }

      ws.on('message', (data) => {
        try {
          const message = JSON.parse(data.toString());
          if (!message || typeof message.type !== 'string') {
            if (client) this.send(client, { type: 'PROTOCOL_ERROR', error: 'Message type is required' });
            else ws.close(1008, 'Invalid authentication message');
            return;
          }

          const pending = this.pendingDeviceAuth.get(ws);
          if (pending) {
            if (message.type !== 'AUTH') {
              ws.close(1008, 'Device authentication required');
              return;
            }
            void this.authenticateDeviceSocket(ws, pending, message).then((ok) => {
              // Device registration only occurs after the signed nonce succeeds.
            });
            return;
          }

          if (!client) {
            client = [...this.clients.values()].find((candidate) => candidate.ws === ws);
          }
          if (!client) return;
          void this.handleMessage(client, message).catch((error) => {
            console.error('[SignalingHub] Message handler failed:', error);
            this.send(client, { type: 'PROTOCOL_ERROR', error: 'Backend could not process this request' });
          });
        } catch {
          if (client) this.send(client, { type: 'PROTOCOL_ERROR', error: 'Invalid JSON message' });
          else ws.close(1008, 'Invalid JSON authentication message');
        }
      });

      ws.on('close', () => {
        this.pendingDeviceAuth.delete(ws);
        const attached = client || [...this.clients.values()].find((candidate) => candidate.ws === ws);
        if (attached) this.handleClientClose(attached.id, ws, attached);
      });
    });
  }

  private async handlePairByCode(sender: ClientConnection, message: any): Promise<void> {
    if (sender.type !== 'CONTROLLER' && sender.type !== 'WINDOWS') {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Only a controller can submit a pairing code' });
      return;
    }
    // A per-socket limit alone can be bypassed by repeatedly reconnecting a
    // browser controller (each connection receives a fresh ephemeral ID).
    // Also apply a process-wide cap; Cloud Run is intentionally single-instance
    // until live WebSocket routing is shared across instances.
    if (!AuthService.checkRateLimit('pairing:global', PAIRING_GLOBAL_RATE_LIMIT, PAIRING_RATE_WINDOW_MS) ||
        !AuthService.checkRateLimit(`pair:${sender.id}`, PAIRING_RATE_LIMIT, PAIRING_RATE_WINDOW_MS)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Too many pairing attempts. Try again in a few minutes.' });
      return;
    }

    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
    const code = String(message.code || message.pairingCode || payload.code || '').trim();
    if (!/^\d{3}-?\d{3}$/.test(code)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Enter a valid 6-digit pairing code' });
      return;
    }
    const normalizedCode = code.includes('-') ? code : `${code.slice(0, 3)}-${code.slice(3)}`;
    const receiverId = await DeviceService.peekPairingCode(normalizedCode);
    const receiver = receiverId ? this.clients.get(receiverId) : undefined;
    if (!receiverId || !receiver || receiver.type !== 'RECEIVER' || receiver.ws.readyState !== WebSocket.OPEN) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Invalid, expired, or offline pairing code' });
      return;
    }
    if (this.getActivePair(sender.id) || this.getActivePair(receiverId)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'One of these devices is already in an active session' });
      return;
    }

    const key = this.pairKey(sender.id, receiverId);
    for (const [pendingKey, pendingPair] of this.pendingPairs) {
      if (Date.now() - pendingPair.createdAt > PAIRING_CODE_TTL_MS) {
        this.pendingPairs.delete(pendingKey);
        this.send(this.clients.get(pendingPair.controllerId), { type: 'PAIR_ERROR', error: 'Pairing request expired before approval' });
      }
    }
    if (this.pendingPairs.has(key)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'A pairing request is already pending' });
      return;
    }
    if (await DeviceService.validateAndConsumePairingCode(normalizedCode) !== receiverId) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Pairing code was already used or expired' });
      return;
    }

    const requestedScopes = this.normalizeRequestedScopes(message.requestedScopes || payload.requestedScopes);
    const pair: PairRecord = {
      controllerId: sender.id,
      receiverId,
      createdAt: Date.now(),
      requestedScopes,
      approvedScopes: [],
    };
    this.pendingPairs.set(key, pair);
    this.send(receiver, {
      type: 'PAIR_REQUEST',
      sender: sender.id,
      senderId: sender.id,
      controllerId: sender.id,
      operatorName: String(message.operatorName || message.controllerName || payload.operatorName || 'Mahi Controller').slice(0, 100),
      operatorLocation: String(message.operatorLocation || payload.operatorLocation || 'Remote Controller').slice(0, 100),
      fingerprint: sender.fingerprint || String(message.fingerprint || payload.fingerprint || ''),
      requestedScopes,
      timestamp: Date.now(),
    });
    this.send(sender, { type: 'PAIR_PENDING', receiverId, expiresAt: Date.now() + PAIRING_CODE_TTL_MS });
  }

  private handleDirectPairRequest(sender: ClientConnection, message: any): void {
    if (sender.type !== 'CONTROLLER' && sender.type !== 'WINDOWS') return;
    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
    const receiverId = String(message.recipient || message.targetDeviceId || payload.targetDeviceId || '');
    const receiver = this.clients.get(receiverId);
    if (!receiver || receiver.type !== 'RECEIVER' || receiver.ws.readyState !== WebSocket.OPEN) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'Target Android receiver is offline' });
      return;
    }
    if (this.getActivePair(sender.id) || this.getActivePair(receiverId)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'One of these devices is already in an active session' });
      return;
    }

    const key = this.pairKey(sender.id, receiverId);
    if (this.pendingPairs.has(key)) {
      this.send(sender, { type: 'PAIR_ERROR', error: 'A pairing request is already pending' });
      return;
    }
    const requestedScopes = this.normalizeRequestedScopes(message.requestedScopes || payload.requestedScopes);
    const pair: PairRecord = {
      controllerId: sender.id,
      receiverId,
      createdAt: Date.now(),
      requestedScopes,
      approvedScopes: [],
    };
    this.pendingPairs.set(key, pair);
    this.send(receiver, {
      type: 'PAIR_REQUEST',
      sender: sender.id,
      senderId: sender.id,
      controllerId: sender.id,
      operatorName: String(message.operatorName || payload.operatorName || 'Mahi Controller').slice(0, 100),
      operatorLocation: String(message.operatorLocation || payload.operatorLocation || 'Remote Controller').slice(0, 100),
      fingerprint: sender.fingerprint || String(message.operatorFingerprint || payload.fingerprint || ''),
      requestedScopes,
      timestamp: Date.now(),
    });
  }

  private async handleMessage(sender: ClientConnection, message: any): Promise<void> {
    const type = message.type as string;
    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};

    if (type === 'PING') {
      this.send(sender, { type: 'PONG', timestamp: Date.now() });
      return;
    }
    if (type === 'REGISTER') {
      this.send(sender, { type: 'REGISTER_ACK', status: 'OK', deviceId: sender.id });
      return;
    }
    if (type === 'REGISTER_PAIRING_CODE') {
      if (sender.type !== 'RECEIVER') {
        this.send(sender, { type: 'PAIR_ERROR', error: 'Only a receiver can register a pairing code' });
        return;
      }
      const code = String(message.code || message.pairingCode || payload.code || '');
      const expiresAt = Number(message.expiresAt || payload.expiresAt || 0);
      if (!/^\d{3}-\d{3}$/.test(code) || !Number.isFinite(expiresAt) ||
          expiresAt <= Date.now() || expiresAt > Date.now() + PAIRING_CODE_TTL_MS + 5000) {
        this.send(sender, { type: 'PAIR_ERROR', error: 'Invalid pairing code or expiry' });
        return;
      }
      try {
        await DeviceService.storePairingCode(sender.id, code, expiresAt);
        this.send(sender, { type: 'CODE_REGISTERED_ACK', code, expiresAt });
      } catch (error: any) {
        console.error('[SignalingHub] Pairing-code persistence failed:', error?.message);
        this.send(sender, { type: 'PAIR_ERROR', error: 'Firebase could not save the pairing code. Check backend configuration.' });
      }
      return;
    }
    if (type === 'PAIR_BY_CODE' || type === 'PAIR_CODE_CONNECT') {
      void this.handlePairByCode(sender, message).catch((error) => {
        console.error('[SignalingHub] Pair-by-code failed:', error);
        this.send(sender, { type: 'PAIR_ERROR', error: 'Firebase pairing service is temporarily unavailable' });
      });
      return;
    }
    if (type === 'PAIR_REQUEST') {
      this.handleDirectPairRequest(sender, message);
      return;
    }

    if (type === 'PAIR_ACCEPT' || type === 'PAIR_REJECT') {
      if (sender.type !== 'RECEIVER') return;
      const receiverId = sender.id;
      const controllerId = String(message.recipient || message.targetDeviceId || payload.controllerId || '');
      const key = this.pairKey(controllerId, receiverId);
      const pending = this.pendingPairs.get(key);
      if (!pending || pending.receiverId !== receiverId) {
        this.send(sender, { type: 'PAIR_ERROR', error: 'No matching pending controller request exists' });
        return;
      }
      if (Date.now() - pending.createdAt > PAIRING_CODE_TTL_MS) {
        this.pendingPairs.delete(key);
        this.send(sender, { type: 'PAIR_ERROR', error: 'Pairing request expired before approval' });
        this.send(this.clients.get(controllerId), { type: 'PAIR_ERROR', error: 'Pairing request expired before approval' });
        return;
      }
      this.pendingPairs.delete(key);
      if (type === 'PAIR_REJECT') {
        this.send(this.clients.get(controllerId), {
          type: 'PAIR_REJECT',
          sender: receiverId,
          senderId: receiverId,
          reason: String(message.reason || payload.reason || 'User declined connection request'),
          timestamp: Date.now(),
        });
        return;
      }
      const requestedApprovedScopes: string[] = Array.isArray(payload.approvedScopes)
        ? (payload.approvedScopes as unknown[]).map((scope) => String(scope))
        : [];
      const approvedScopes: string[] = Array.from(
        new Set<string>(requestedApprovedScopes.filter((scope) => pending.requestedScopes.includes(scope)))
      );
      if (approvedScopes.length === 0) {
        this.send(sender, { type: 'PAIR_ERROR', error: 'No requested permissions were approved' });
        this.send(this.clients.get(controllerId), { type: 'PAIR_ERROR', error: 'Receiver did not approve any requested permissions' });
        return;
      }
      const sessionId = String(payload.sessionId || message.sessionId || crypto.randomUUID());
      const approvedPair: PairRecord = { ...pending, approvedScopes, sessionId };
      this.activePairs.set(key, approvedPair);
      void DeviceService.startSession(sessionId, receiverId, this.clients.get(controllerId)?.fingerprint || '')
        .catch((error) => console.warn('[SignalingHub] Could not persist active session:', error));
      this.send(this.clients.get(controllerId), {
        type: 'PAIR_ACCEPT',
        sender: receiverId,
        senderId: receiverId,
        payload: { ...payload, approvedScopes },
        approvedScopes,
        sessionId,
        receiverName: payload.receiverName || message.receiverName,
        fingerprint: payload.fingerprint || message.fingerprint,
        timestamp: Date.now(),
      });
      this.send(sender, { type: 'PAIR_SESSION_ESTABLISHED', controllerId, timestamp: Date.now() });
      return;
    }

    const requestedPeerId = String(message.recipient || message.targetDeviceId || '');
    const pair = this.getActivePair(sender.id, requestedPeerId || undefined);
    if (!pair) {
      this.send(sender, {
        type: 'COMMAND_ACK',
        sequence: message.sequence,
        success: false,
        error: 'No owner-approved active session for this command',
      });
      return;
    }

    const peerId = pair.controllerId === sender.id ? pair.receiverId : pair.controllerId;
    const peer = this.clients.get(peerId);
    if (!peer || peer.ws.readyState !== WebSocket.OPEN) {
      this.send(sender, { type: 'SESSION_ENDED', peerId, reason: 'Paired device is offline', timestamp: Date.now() });
      this.removePair(pair, 'Paired device is offline');
      return;
    }

    const allowedSessionMessages = new Set([
      'SDP_OFFER', 'SDP_ANSWER', 'ICE_CANDIDATE', 'DISPLAY_INFO',
      'INPUT_EVENT', 'APP_COMMAND', 'FILE_COMMAND', 'DIAGNOSTICS_RUN',
      'DIAGNOSTICS_RESULT', 'APP_LIST_RESPONSE', 'FILE_LIST_RESPONSE',
      'FILE_CHUNK_RESPONSE', 'RESOLUTION_SYNC', 'EMERGENCY_DISCONNECT',
    ]);
    if (!allowedSessionMessages.has(type)) {
      this.send(sender, { type: 'PROTOCOL_ERROR', error: `Unsupported message type: ${type}` });
      return;
    }

    const requiredScope = this.requiredScopeForMessage(type);
    if (requiredScope && !pair.approvedScopes.includes(requiredScope)) {
      this.send(sender, {
        type: 'COMMAND_ACK',
        sequence: message.sequence,
        success: false,
        error: `Receiver did not approve the required permission: ${requiredScope}`,
      });
      return;
    }

    this.send(peer, {
      ...message,
      recipient: peerId,
      senderId: sender.id,
      sender: sender.id,
    });

    if (type === 'EMERGENCY_DISCONNECT') {
      this.removePair(pair, 'Session ended by a participant');
    }
    // Do not synthesize a successful command ACK. The receiver must report the
    // actual execution result; forwarding a packet is not proof of execution.
  }
}
