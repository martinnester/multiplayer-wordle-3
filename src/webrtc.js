// Serverless WebRTC PeerConnection + compact SDP signal codec.
// Uses non-trickle ICE (bundling gathered candidates into the SDP) so peers
// connect via a simple copy/paste code or invite URL without any signaling server.

export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressBytes(bytes) {
  if (typeof CompressionStream === 'undefined') {
    return { compressed: false, data: bytes };
  }
  const stream = new CompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const out = await new Response(stream.readable).arrayBuffer();
  return { compressed: true, data: new Uint8Array(out) };
}

async function decompressBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream.');
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const out = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(out);
}

/**
 * Encode an RTCSessionDescription ({ type, sdp }) into a compact shareable string.
 * Prefixes:
 *   MWO1. / MWA1. => deflate-raw compressed offer / answer
 *   MWO0. / MWA0. => uncompressed offer / answer fallback
 */
export async function encodeSignal(description) {
  if (!description || !description.sdp || (description.type !== 'offer' && description.type !== 'answer')) {
    throw new Error('Invalid session description.');
  }
  const rawBytes = new TextEncoder().encode(description.sdp);
  const { compressed, data } = await compressBytes(rawBytes);
  const kind = description.type === 'offer' ? 'O' : 'A';
  const version = compressed ? '1' : '0';
  return `MW${kind}${version}.${bytesToBase64Url(data)}`;
}

/**
 * Extract and decode a signal code (accepts raw code or a full URL containing #invite=...).
 */
export async function decodeSignal(input) {
  let text = String(input || '').trim();
  if (!text) {
    throw new Error('Signal code is empty.');
  }

  // Allow pasting a full invite URL containing #invite=... or ?invite=...
  const urlMatch = text.match(/[#?&]invite=([A-Za-z0-9._-]+)/);
  if (urlMatch) {
    text = urlMatch[1];
  }

  // Remove accidental whitespace/newlines from chat wrapping
  text = text.replace(/\s+/g, '');

  const match = text.match(/^MW([OA])([01])\.([A-Za-z0-9_-]+)$/);
  if (!match) {
    throw new Error('Invalid signal code format. Make sure you copied the full code.');
  }

  const [, kind, version, payload] = match;
  const type = kind === 'O' ? 'offer' : 'answer';
  const encodedBytes = base64UrlToBytes(payload);
  const rawBytes = version === '1' ? await decompressBytes(encodedBytes) : encodedBytes;
  const sdp = new TextDecoder().decode(rawBytes);

  if (!sdp.includes('v=0')) {
    throw new Error('Corrupted signal code (invalid SDP).');
  }

  return { type, sdp };
}

/**
 * Wait for ICE gathering to complete (or timeout so offline/restricted networks don't stall).
 */
function waitForIceGathering(pc, timeoutMs = 3500) {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      resolve();
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
  });
}

/**
 * Manages a single peer-to-peer WebRTC connection and its DataChannel.
 */
export class PeerSession {
  constructor({ iceServers = DEFAULT_ICE_SERVERS, onStateChange, onMessage, onError } = {}) {
    this.iceServers = iceServers;
    this.onStateChange = onStateChange || (() => {});
    this.onMessage = onMessage || (() => {});
    this.onError = onError || (() => {});

    this.pc = null;
    this.channel = null;
    this.role = null; // 'host' | 'guest'
    this.state = 'idle'; // 'idle' | 'gathering' | 'waiting' | 'connecting' | 'connected' | 'disconnected' | 'closed'
  }

  _setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange(next);
  }

  _initPeerConnection() {
    this.close({ silent: true });
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('WebRTC (RTCPeerConnection) is not supported in this browser.');
    }

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;

    pc.addEventListener('connectionstatechange', () => {
      const s = pc.connectionState;
      if (s === 'connected') {
        if (this.channel && this.channel.readyState === 'open') {
          this._setState('connected');
        }
      } else if (s === 'disconnected' || s === 'failed') {
        this._setState('disconnected');
      } else if (s === 'closed') {
        this._setState('closed');
      }
    });

    pc.addEventListener('iceconnectionstatechange', () => {
      const s = pc.iceConnectionState;
      if (s === 'failed' || s === 'disconnected') {
        this._setState('disconnected');
      }
    });

    return pc;
  }

  _bindChannel(channel) {
    this.channel = channel;

    channel.addEventListener('open', () => {
      this._setState('connected');
    });

    channel.addEventListener('close', () => {
      if (this.state !== 'closed') {
        this._setState('disconnected');
      }
    });

    channel.addEventListener('error', (event) => {
      this.onError(new Error(event?.error?.message || 'WebRTC DataChannel error'));
    });

    channel.addEventListener('message', (event) => {
      this.onMessage(event.data);
    });
  }

  /**
   * Host flow step 1: create offer and gather ICE candidates into a compact invite code.
   */
  async createOffer() {
    this.role = 'host';
    const pc = this._initPeerConnection();
    this._setState('gathering');

    const channel = pc.createDataChannel('wordle', { ordered: true });
    this._bindChannel(channel);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    this._setState('waiting');
    return encodeSignal(pc.localDescription);
  }

  /**
   * Guest flow: accept host's offer code, create answer with ICE candidates, return reply code.
   */
  async acceptOfferAndCreateAnswer(offerCode) {
    this.role = 'guest';
    const offerDesc = await decodeSignal(offerCode);
    if (offerDesc.type !== 'offer') {
      throw new Error('Expected a Host Invite code (starts with MWO), but got a Reply code.');
    }

    const pc = this._initPeerConnection();
    this._setState('gathering');

    pc.addEventListener('datachannel', (event) => {
      this._bindChannel(event.channel);
    });

    await pc.setRemoteDescription(offerDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    this._setState('waiting');
    return encodeSignal(pc.localDescription);
  }

  /**
   * Host flow step 2: accept guest's reply code to complete the P2P handshake.
   */
  async acceptAnswer(answerCode) {
    if (!this.pc || this.role !== 'host') {
      throw new Error('Create a room first before pasting a reply code.');
    }
    const answerDesc = await decodeSignal(answerCode);
    if (answerDesc.type !== 'answer') {
      throw new Error('Expected a Guest Reply code (starts with MWA), but got an Invite code.');
    }

    this._setState('connecting');
    await this.pc.setRemoteDescription(answerDesc);
  }

  send(data) {
    if (!this.channel || this.channel.readyState !== 'open') {
      return false;
    }
    this.channel.send(data);
    return true;
  }

  close({ silent = false } = {}) {
    if (this.channel) {
      try {
        this.channel.close();
      } catch {
        // ignore
      }
      this.channel = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (!silent) {
      this._setState('closed');
    }
  }
}

/**
 * Optional same-browser tab discovery using BroadcastChannel.
 * Still establishes a real WebRTC PeerConnection — only automates copying SDP
 * between two tabs on the same device for quick local play/testing.
 */
export class LocalTabSignaler {
  constructor({ peerId, onHostDiscovered, onAnswerReceived }) {
    this.peerId = peerId;
    this.onHostDiscovered = onHostDiscovered || (() => {});
    this.onAnswerReceived = onAnswerReceived || (() => {});
    this.channel = typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel('multiplayer-wordle-webrtc-v1')
      : null;
    this.hostedOffer = null;

    if (this.channel) {
      this.channel.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.from === this.peerId) return;

        if (msg.kind === 'discover' && this.hostedOffer) {
          this.channel.postMessage({
            kind: 'host_offer',
            from: this.peerId,
            hostName: this.hostedOffer.hostName,
            offerCode: this.hostedOffer.offerCode,
          });
        } else if (msg.kind === 'host_offer') {
          this.onHostDiscovered({
            hostId: msg.from,
            hostName: msg.hostName,
            offerCode: msg.offerCode,
          });
        } else if (msg.kind === 'guest_answer' && msg.targetHostId === this.peerId) {
          this.onAnswerReceived(msg.answerCode);
        }
      });
    }
  }

  advertiseHost(hostName, offerCode) {
    this.hostedOffer = { hostName, offerCode };
    this.channel?.postMessage({
      kind: 'host_offer',
      from: this.peerId,
      hostName,
      offerCode,
    });
  }

  stopAdvertising() {
    this.hostedOffer = null;
  }

  discoverHosts() {
    this.channel?.postMessage({ kind: 'discover', from: this.peerId });
  }

  sendAnswerToHost(targetHostId, answerCode) {
    this.channel?.postMessage({
      kind: 'guest_answer',
      from: this.peerId,
      targetHostId,
      answerCode,
    });
  }

  close() {
    this.hostedOffer = null;
    this.channel?.close();
  }
}
