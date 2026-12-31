import {
  parsePartnerMessage,
  serializePartnerMessage,
  type PartnerMessage,
} from './partnerVisualizer';
import type { KeyboardSize } from './keyboardGeometry';

export const PARTNER_RELAY_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
] as const;

export const PAIRING_CODE_LENGTH = 5;

export type RelayConnectionState =
  | 'idle'
  | 'connecting'
  | 'waiting_peer'
  | 'connected'
  | 'error';

export type PartnerRelayRole = 'android' | 'web_hud' | 'partner_pc';

export interface RelayHandshakePayload {
  type: 'hello' | 'ack';
  role: PartnerRelayRole;
  code: string;
  senderId: string;
  timestampMs: number;
}

export interface RemoteCalibState {
  corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ];
  isLocked: boolean;
  autoAruco: boolean;
  mirrorX: boolean;
  mirrorY: boolean;
  torch: boolean;
  micTrigger: boolean;
  sensitivity: number;
  paperCalibrated: boolean;
  linesLocked: boolean;
  tiltDeg: number;
  keyboardSize?: KeyboardSize;
  snapshotJpg?: string;
  snapshotMirrorX?: boolean;
  snapshotMirrorY?: boolean;
}

export type RemoteCalibCommand =
  | { action: 'requestState' }
  | {
      action: 'setCorners';
      mirrorX?: boolean;
      mirrorY?: boolean;
      corners: [
        [number, number],
        [number, number],
        [number, number],
        [number, number],
      ];
    }
  | {
      action: 'setOptions';
      isLocked?: boolean;
      autoAruco?: boolean;
      mirrorX?: boolean;
      mirrorY?: boolean;
      torch?: boolean;
      micTrigger?: boolean;
      sensitivity?: number;
    }
  | { action: 'captureRef' }
  | { action: 'startPaperCalib' }
  | { action: 'resetCalib' }
  | { action: 'setGuideNotes'; left: number[]; right: number[]; waiting: number[] };

export type IncomingRelayPacket =
  | { kind: 'handshake'; payload: RelayHandshakePayload }
  | { kind: 'midi'; message: PartnerMessage; senderId?: string }
  | { kind: 'calibState'; payload: RemoteCalibState };

/**
 * Generates a random 5-digit pairing code (10000..99999).
 */
export function generatePairingCode(): string {
  const num = 10000 + Math.floor(Math.random() * 90000);
  return String(num);
}

/**
 * Normalizes user input to digits only (max 5 chars).
 */
export function sanitizePairingCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, PAIRING_CODE_LENGTH);
}

export function isValidPairingCode(code: string): boolean {
  return /^\d{5}$/.test(code);
}

export function getRoomTopic(code: string): string {
  return `paperpiano/v1/room/${sanitizePairingCode(code)}`;
}

// ============================================================================
// Pure MQTT 3.1.1 Binary Packet Encoder / Decoder (zero external dependencies)
// Runs over WSS (HTTPS-safe for Netlify) and matches Android PartnerStreamClient.kt
// ============================================================================

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeRemainingLength(length: number): number[] {
  const out: number[] = [];
  let x = length;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded |= 0x80;
    out.push(encoded);
  } while (x > 0);
  return out;
}

function encodeUtf8String(str: string): Uint8Array {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

export function buildMqttConnectPacket(clientId: string, keepAliveSec = 45): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  const clientBytes = encodeUtf8String(clientId);
  // Variable header: protoName (6) + level (1) + flags (1) + keepAlive (2) = 10 bytes
  const remLen = protoName.length + 4 + clientBytes.length;
  const remBytes = encodeRemainingLength(remLen);
  const packet = new Uint8Array(new ArrayBuffer(1 + remBytes.length + remLen));
  let p = 0;
  packet[p++] = 0x10; // CONNECT
  packet.set(remBytes, p);
  p += remBytes.length;
  packet.set(protoName, p);
  p += protoName.length;
  packet[p++] = 0x04; // Protocol Level 4 (MQTT 3.1.1)
  packet[p++] = 0x02; // Clean Session = 1
  packet[p++] = (keepAliveSec >> 8) & 0xff;
  packet[p++] = keepAliveSec & 0xff;
  packet.set(clientBytes, p);
  return packet;
}

export function buildMqttSubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const remLen = 2 + topicBytes.length + 1; // packetId(2) + topic + qos(1)
  const remBytes = encodeRemainingLength(remLen);
  const packet = new Uint8Array(new ArrayBuffer(1 + remBytes.length + remLen));
  let p = 0;
  packet[p++] = 0x82; // SUBSCRIBE (QoS 1 header flag required by spec)
  packet.set(remBytes, p);
  p += remBytes.length;
  packet[p++] = (packetId >> 8) & 0xff;
  packet[p++] = packetId & 0xff;
  packet.set(topicBytes, p);
  p += topicBytes.length;
  packet[p++] = 0x00; // Requested QoS 0 (minimum latency)
  return packet;
}

export function buildMqttPublishPacket(topic: string, payloadUtf8: string): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const payloadBytes = textEncoder.encode(payloadUtf8);
  const remLen = topicBytes.length + payloadBytes.length;
  const remBytes = encodeRemainingLength(remLen);
  const packet = new Uint8Array(new ArrayBuffer(1 + remBytes.length + remLen));
  let p = 0;
  packet[p++] = 0x30; // PUBLISH QoS 0
  packet.set(remBytes, p);
  p += remBytes.length;
  packet.set(topicBytes, p);
  p += topicBytes.length;
  packet.set(payloadBytes, p);
  return packet;
}

export function buildMqttPingReqPacket(): Uint8Array<ArrayBuffer> {
  const packet = new Uint8Array(new ArrayBuffer(2));
  packet[0] = 0xc0;
  packet[1] = 0x00;
  return packet;
}

export interface DecodedMqttPublish {
  topic: string;
  payload: string;
}

/**
 * Decodes one or more MQTT 3.1.1 packets from a WebSocket binary frame.
 */
export function decodeMqttPackets(buffer: Uint8Array): {
  connAck: boolean;
  publishes: DecodedMqttPublish[];
} {
  let connAck = false;
  const publishes: DecodedMqttPublish[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const header = buffer[offset++];
    const packetType = (header >> 4) & 0x0f;

    let multiplier = 1;
    let remLen = 0;
    let byte = 0;
    let guard = 0;
    do {
      if (offset >= buffer.length || guard++ > 4) return { connAck, publishes };
      byte = buffer[offset++];
      remLen += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while ((byte & 0x80) !== 0);

    if (offset + remLen > buffer.length) break;
    const bodyStart = offset;
    const bodyEnd = offset + remLen;
    offset = bodyEnd;

    if (packetType === 2 && remLen >= 2) {
      // CONNACK: return code 0 = accepted
      if (buffer[bodyStart + 1] === 0) connAck = true;
    } else if (packetType === 3 && remLen >= 2) {
      // PUBLISH
      const qos = (header >> 1) & 0x03;
      const topicLen = (buffer[bodyStart] << 8) | buffer[bodyStart + 1];
      const topicStart = bodyStart + 2;
      const topicEnd = topicStart + topicLen;
      if (topicEnd <= bodyEnd) {
        const topic = textDecoder.decode(buffer.subarray(topicStart, topicEnd));
        const payloadStart = topicEnd + (qos > 0 ? 2 : 0);
        if (payloadStart <= bodyEnd) {
          const payload = textDecoder.decode(buffer.subarray(payloadStart, bodyEnd));
          publishes.push({ topic, payload });
        }
      }
    }
  }

  return { connAck, publishes };
}

export function parseRelayEnvelope(
  rawJson: string,
  ownSenderId: string
): IncomingRelayPacket | null {
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.senderId === 'string' && obj.senderId === ownSenderId) {
      return null; // Ignore our own echo from MQTT broker
    }

    if (
      (obj.type === 'hello' || obj.type === 'ack') &&
      typeof obj.code === 'string' &&
      typeof obj.role === 'string'
    ) {
      return {
        kind: 'handshake',
        payload: {
          type: obj.type,
          role: obj.role as PartnerRelayRole,
          code: obj.code,
          senderId: typeof obj.senderId === 'string' ? obj.senderId : 'remote',
          timestampMs: typeof obj.timestampMs === 'number' ? obj.timestampMs : Date.now(),
        },
      };
    }

    if (obj.type === 'calibState' && Array.isArray(obj.corners) && obj.corners.length === 4) {
      const parsedCorners: [number, number][] = [];
      for (const pair of obj.corners) {
        if (
          Array.isArray(pair) &&
          pair.length >= 2 &&
          typeof pair[0] === 'number' &&
          typeof pair[1] === 'number' &&
          Number.isFinite(pair[0]) &&
          Number.isFinite(pair[1])
        ) {
          parsedCorners.push([
            Math.max(0.005, Math.min(0.995, pair[0])),
            Math.max(0.005, Math.min(0.995, pair[1])),
          ]);
        }
      }
      if (parsedCorners.length === 4) {
        return {
          kind: 'calibState',
          payload: {
            corners: [
              parsedCorners[0],
              parsedCorners[1],
              parsedCorners[2],
              parsedCorners[3],
            ],
            isLocked: Boolean(obj.isLocked),
            autoAruco: Boolean(obj.autoAruco),
            mirrorX: Boolean(obj.mirrorX),
            mirrorY: Boolean(obj.mirrorY),
            torch: Boolean(obj.torch),
            micTrigger: Boolean(obj.micTrigger),
            sensitivity:
              typeof obj.sensitivity === 'number' && Number.isFinite(obj.sensitivity)
                ? Math.max(0.1, Math.min(1.0, obj.sensitivity))
                : 0.65,
            paperCalibrated: Boolean(obj.paperCalibrated),
            linesLocked: Boolean(obj.linesLocked),
            keyboardSize: obj.keyboardSize === 61 || obj.keyboardSize === 88 ? obj.keyboardSize : undefined,
            tiltDeg:
              typeof obj.tiltDeg === 'number' && Number.isFinite(obj.tiltDeg)
                ? Math.round(obj.tiltDeg)
                : 90,
            snapshotJpg:
              typeof obj.snapshotJpg === 'string' && obj.snapshotJpg.length > 0
                ? obj.snapshotJpg
                : undefined,
            snapshotMirrorX: typeof obj.snapshotMirrorX === 'boolean' ? obj.snapshotMirrorX : Boolean(obj.mirrorX),
            snapshotMirrorY: typeof obj.snapshotMirrorY === 'boolean' ? obj.snapshotMirrorY : Boolean(obj.mirrorY),
          },
        };
      }
    }

    const midiMsg = parsePartnerMessage(obj);
    if (midiMsg) {
      return {
        kind: 'midi',
        message: midiMsg,
        senderId: typeof obj.senderId === 'string' ? obj.senderId : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface PartnerRelayCallbacks {
  onStateChange: (state: RelayConnectionState, peerLabel?: string) => void;
  onMidiMessage: (msg: PartnerMessage) => void;
  onCalibState?: (state: RemoteCalibState) => void;
}

/**
 * Browser WSS Relay Client for 5-digit pairing code handshake.
 * Works directly on HTTPS Netlify deployments without needing any custom backend server.
 */
export class PartnerWssRelayClient {
  private ws: WebSocket | null = null;
  private pingTimer: number | null = null;
  private code = '';
  private topic = '';
  private role: PartnerRelayRole;
  private senderId: string;
  private callbacks: PartnerRelayCallbacks;
  private brokerIndex = 0;
  private connectedToBroker = false;
  private peerPaired = false;
  private disposed = false;

  constructor(role: PartnerRelayRole, callbacks: PartnerRelayCallbacks) {
    this.role = role;
    this.callbacks = callbacks;
    this.senderId = `pp_${role}_${Math.random().toString(36).slice(2, 8)}`;
  }

  connect(rawCode: string): void {
    const clean = sanitizePairingCode(rawCode);
    if (!isValidPairingCode(clean)) {
      this.callbacks.onStateChange('error');
      return;
    }
    this.disconnect();
    this.disposed = false;
    this.code = clean;
    this.topic = getRoomTopic(clean);
    this.brokerIndex = 0;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.disposed) return;
    const brokerUrl = PARTNER_RELAY_BROKERS[this.brokerIndex];
    this.connectedToBroker = false;
    this.peerPaired = false;
    this.callbacks.onStateChange('connecting');

    try {
      const ws = new WebSocket(brokerUrl, ['mqtt']);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (!this.connectedToBroker && ws.readyState !== WebSocket.CLOSED) {
          ws.close();
        }
      }, 6500);

      ws.onopen = () => {
        ws.send(buildMqttConnectPacket(this.senderId, 45));
      };

      ws.onmessage = (event: MessageEvent) => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const decoded = decodeMqttPackets(new Uint8Array(event.data));

        if (decoded.connAck && !this.connectedToBroker) {
          window.clearTimeout(connectTimeout);
          this.connectedToBroker = true;
          ws.send(buildMqttSubscribePacket(1, this.topic));
          this.publishHandshake('hello');
          this.callbacks.onStateChange('waiting_peer');

          this.pingTimer = window.setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
              this.ws.send(buildMqttPingReqPacket());
            }
          }, 25000);
        }

        for (const pub of decoded.publishes) {
          const parsed = parseRelayEnvelope(pub.payload, this.senderId);
          if (!parsed) continue;
          if (parsed.kind === 'handshake') {
            const peerName =
              parsed.payload.role === 'android'
                ? 'Android-App'
                : parsed.payload.role === 'web_hud'
                ? 'Live-HUD (Browser)'
                : 'Partner-PC';
            if (parsed.payload.type === 'hello') {
              this.publishHandshake('ack');
            }
            if (!this.peerPaired) {
              this.peerPaired = true;
              this.callbacks.onStateChange('connected', peerName);
            }
          } else if (parsed.kind === 'midi') {
            if (!this.peerPaired) {
              this.peerPaired = true;
              this.callbacks.onStateChange('connected', 'Verbundenes Gerät');
            }
            this.callbacks.onMidiMessage(parsed.message);
          } else if (parsed.kind === 'calibState') {
            if (!this.peerPaired) {
              this.peerPaired = true;
              this.callbacks.onStateChange('connected', 'Android-App');
            }
            this.callbacks.onCalibState?.(parsed.payload);
          }
        }
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.disposed) return;

        // Try fallback WSS broker if primary failed before CONNACK
        if (!this.connectedToBroker && this.brokerIndex + 1 < PARTNER_RELAY_BROKERS.length) {
          this.brokerIndex += 1;
          this.openSocket();
          return;
        }
        this.callbacks.onStateChange(this.connectedToBroker ? 'idle' : 'error');
      };
    } catch {
      this.callbacks.onStateChange('error');
    }
  }

  private publishHandshake(type: 'hello' | 'ack'): void {
    const payload: RelayHandshakePayload = {
      type,
      role: this.role,
      code: this.code,
      senderId: this.senderId,
      timestampMs: Date.now(),
    };
    this.sendRawJson(JSON.stringify(payload));
  }

  sendMidi(msg: PartnerMessage): void {
    if (!this.connectedToBroker || this.ws?.readyState !== WebSocket.OPEN) return;
    const base = JSON.parse(serializePartnerMessage(msg)) as Record<string, unknown>;
    base.senderId = this.senderId;
    this.sendRawJson(JSON.stringify(base));
  }

  sendRemoteCommand(cmd: RemoteCalibCommand): void {
    if (!this.connectedToBroker || this.ws?.readyState !== WebSocket.OPEN) return;
    const envelope: Record<string, unknown> = {
      type: 'remoteCmd',
      senderId: this.senderId,
      ...cmd,
    };
    this.sendRawJson(JSON.stringify(envelope));
  }

  private sendRawJson(json: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.topic) return;
    this.ws.send(buildMqttPublishPacket(this.topic, json));
  }

  disconnect(): void {
    this.disposed = true;
    this.connectedToBroker = false;
    this.peerPaired = false;
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
