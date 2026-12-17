// DuoBook on the web: the connection to a Mac, through DuoBook's relay. The same protocol as the
// iPhone app (Sources/DuoKit: Relay.swift, FramedConnection.swift, SecureChannel.swift,
// Protocol.swift), over a WebSocket the relay joins to the Mac's connection.

import { t } from "./text.js";
import * as dc from "./duocrypto.js";

export const MessageType = {
  clientHello: 0x01, hostInfo: 0x02, input: 0x10, videoFrame: 0x20, requestKeyframe: 0x21,
  cursor: 0x22, cursorShape: 0x23, audioConfig: 0x30, audioPacket: 0x31, clipboard: 0x40,
  keyboardLayout: 0x46, selectInputSource: 0x47, macNotice: 0x48, copy: 0x4e, spaces: 0x4f, ping: 0x50, showSpace: 0x52, pong: 0x51,
  microphoneWanted: 0x5a, microphoneConfig: 0x5b, microphonePacket: 0x5c, pairingResult: 0x60, settings: 0x70, bye: 0x7f,
};

const PROTOCOL_VERSION = 1;
const MAX_FRAME = 8 * 1024 * 1024;

const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export { b64, unb64 };

/** Why a connection didn't work, in words for the page. */
export function describeFailure(reason) {
  switch (reason) {
    case "offline": return t("Your Mac isn’t on DuoBook’s relay right now. Check that it’s awake, that DuoBook Host is open, and that DuoBook Anywhere is on in it.");
    case "subscription": return t("This needs DuoBook Anywhere. Open DuoBook on your iPhone (with DuoBook Anywhere) and connect to this Mac once through DuoBook Anywhere, then try again here.");
    case "busy": return t("DuoBook’s relay is busy, or this subscription is already in use on 4 devices. Try again in a moment.");
    case "timeout": return t("Your Mac didn’t answer. Check that it’s awake and try again.");
    case "rejected": return t("Your Mac doesn’t know this browser anymore (it was removed there). Pair it again.");
    case "decrypt": return t("The connection couldn’t be read. Pair this browser with your Mac again.");
    case "closed": return t("The connection closed.");
    case "network": return t("Couldn’t reach DuoBook’s relay. Check this device’s internet connection.");
    default: return reason;
  }
}

/**
 * One connection to a Mac. `mode` is "pair" (psk null, or the QR code's token when the iPhone
 * approves) or "session" (psk: the 32-byte secret).
 * Events: onCode(code) while pairing, onOpen(), onMessage(type, payload), onClose(reason).
 */
export class DuoConnection {
  constructor({ relayURL, room, mode, deviceID, deviceName, psk }) {
    Object.assign(this, { relayURL, room, mode, deviceID, deviceName, psk });
    this.buffer = new Uint8Array(0);
    this.cipher = null;
    this.closed = false;
    this.onCode = this.onOpen = this.onMessage = this.onClose = () => {};
  }

  start() {
    let ws;
    try {
      ws = new WebSocket(this.relayURL);
    } catch {
      return this.fail("network");
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    let joined = false;
    ws.onopen = () => ws.send(`CLIENT ${this.room}`);
    ws.onerror = () => this.fail(joined ? "closed" : "network");
    ws.onclose = () => this.fail("closed");
    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        if (event.data === "OK") {
          joined = true;
          this.sendHello();
        } else {
          this.fail(event.data.startsWith("ERR ") ? event.data.slice(4) : event.data);
        }
        return;
      }
      this.received(new Uint8Array(event.data));
    };
  }

  sendHello() {
    this.keys = dc.x25519KeyPair();
    const hello = { v: PROTOCOL_VERSION, mode: this.mode, id: this.deviceID, name: this.deviceName,
                    ephemeral: b64(this.keys.public), nonce: b64(dc.randomBytes(16)) };
    this.myHello = dc.utf8(JSON.stringify(hello));
    this.sendFrame(this.myHello);
    this.helloSentAndJoined = true;
  }

  sendFrame(bytes) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frame = new Uint8Array(4 + bytes.length);
    new DataView(frame.buffer).setUint32(0, bytes.length);
    frame.set(bytes, 4);
    this.ws.send(frame);
  }

  /** Bytes waiting to go out on the WebSocket (for keeping input snappy). */
  get backlog() { return this.ws ? this.ws.bufferedAmount : 0; }

  received(chunk) {
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer); joined.set(chunk, this.buffer.length);
    let offset = 0;
    while (joined.length - offset >= 4) {
      const length = new DataView(joined.buffer, offset).getUint32(0);
      if (length > MAX_FRAME) return this.fail("closed");
      if (joined.length - offset - 4 < length) break;
      const frame = joined.subarray(offset + 4, offset + 4 + length);
      offset += 4 + length;
      this.frame(frame);
      if (this.closed) return;
    }
    this.buffer = joined.slice(offset);
  }

  frame(frame) {
    if (!this.cipher) return this.handshake(frame);
    const plain = this.cipher.open(frame);
    if (!plain) return this.fail("decrypt");
    if (plain.length === 0) return;
    this.onMessage(plain[0], plain.subarray(1));
  }

  handshake(frame) {
    let hello;
    try {
      hello = JSON.parse(new TextDecoder().decode(frame));
    } catch {
      return this.fail("closed");
    }
    if (hello.v !== PROTOCOL_VERSION || hello.mode !== this.mode) return this.fail("closed");
    const shared = dc.x25519(this.keys.secret, unb64(hello.ephemeral));
    const transcript = dc.transcript(this.myHello, frame);
    const keys = dc.sessionKeys(shared, this.psk || null, transcript);
    this.cipher = new dc.RecordCipher(keys.send, keys.receive);
    this.macName = hello.name;
    if (this.mode === "pair") this.onCode(dc.pairingCode(shared, transcript));
    this.onOpen();
  }

  send(type, payload = new Uint8Array(0)) {
    if (!this.cipher || this.closed) return;
    const plain = new Uint8Array(1 + payload.length);
    plain[0] = type; plain.set(payload, 1);
    this.sendFrame(this.cipher.seal(plain));
  }

  sendJSON(type, value) { this.send(type, dc.utf8(JSON.stringify(value))); }

  close(reason = "closed") {
    if (this.closed) return;
    if (this.cipher) this.sendJSON(MessageType.bye, { reason: "ended" });
    setTimeout(() => this.fail(reason), 150);
  }

  fail(reason) {
    if (this.closed) return;
    this.closed = true;
    try { this.ws?.close(); } catch { /* already gone */ }
    // The Mac hangs up on a device it doesn't know before saying anything.
    if (reason === "closed" && this.mode === "session" && !this.cipher && this.helloSentAndJoined) reason = "rejected";
    this.onClose(reason);
  }
}

// MARK: Input (InputEvent.swift)

export const Input = {
  key(code, down) { const b = new Uint8Array(4); const v = new DataView(b.buffer); v.setUint8(0, 1); v.setUint16(1, code); v.setUint8(3, down ? 1 : 0); return b; },
  moveTo(x, y) { const b = new Uint8Array(9); const v = new DataView(b.buffer); v.setUint8(0, 3); v.setFloat32(1, x); v.setFloat32(5, y); return b; },
  moveBy(dx, dy) { const b = new Uint8Array(9); const v = new DataView(b.buffer); v.setUint8(0, 2); v.setFloat32(1, dx); v.setFloat32(5, dy); return b; },
  button(button, down) { return new Uint8Array([4, button, down ? 1 : 0]); },
  scroll(dx, dy, phase) { const b = new Uint8Array(10); const v = new DataView(b.buffer); v.setUint8(0, 5); v.setFloat32(1, dx); v.setFloat32(5, dy); v.setUint8(9, phase); return b; },
  releaseAll() { return new Uint8Array([6]); },
  text(s) { const t = dc.utf8(s); const b = new Uint8Array(1 + t.length); b[0] = 7; b.set(t, 1); return b; },
};
export const ScrollPhase = { none: 0, began: 1, changed: 2, ended: 3, momentum: 4, momentumEnded: 5 };
export const MouseButton = { left: 0, right: 1, middle: 2 };

// MARK: Video (Video.swift)

/** Reads a `VideoFrame` message: keyframe flag, timestamp, size, SPS/PPS, AVCC payload. */
export function readVideoFrame(p) {
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let o = 0;
  const isKeyframe = (v.getUint8(o++) & 1) !== 0;
  const timestamp = Number(v.getBigUint64(o)); o += 8;
  const width = v.getUint16(o); o += 2;
  const height = v.getUint16(o); o += 2;
  const count = v.getUint8(o++);
  const sets = [];
  for (let i = 0; i < count; i++) {
    const n = v.getUint16(o); o += 2;
    sets.push(p.subarray(o, o + n)); o += n;
  }
  return { isKeyframe, timestamp, width, height, sets, payload: p.subarray(o) };
}

/** WebCodecs' codec string and avcC box for an SPS and PPS. */
export function avcConfig(sets) {
  const sps = sets.find((s) => (s[0] & 0x1f) === 7), pps = sets.find((s) => (s[0] & 0x1f) === 8);
  if (!sps || !pps) return null;
  const hex2 = (n) => n.toString(16).padStart(2, "0");
  const codec = `avc1.${hex2(sps[1])}${hex2(sps[2])}${hex2(sps[3])}`;
  const avcc = new Uint8Array(11 + sps.length + pps.length);
  avcc.set([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 0xff]);
  avcc.set(sps, 8);
  avcc.set([1, pps.length >> 8, pps.length & 0xff], 8 + sps.length);
  avcc.set(pps, 11 + sps.length);
  return { codec, description: avcc };
}

// MARK: Keys (MacKeyCode.swift): KeyboardEvent.code → macOS virtual key code

export const macKeyCodes = {
  KeyA: 0x00, KeyS: 0x01, KeyD: 0x02, KeyF: 0x03, KeyH: 0x04, KeyG: 0x05, KeyZ: 0x06, KeyX: 0x07, KeyC: 0x08, KeyV: 0x09,
  IntlBackslash: 0x0a, KeyB: 0x0b, KeyQ: 0x0c, KeyW: 0x0d, KeyE: 0x0e, KeyR: 0x0f, KeyY: 0x10, KeyT: 0x11,
  Digit1: 0x12, Digit2: 0x13, Digit3: 0x14, Digit4: 0x15, Digit6: 0x16, Digit5: 0x17, Equal: 0x18, Digit9: 0x19,
  Digit7: 0x1a, Minus: 0x1b, Digit8: 0x1c, Digit0: 0x1d, BracketRight: 0x1e, KeyO: 0x1f, KeyU: 0x20, BracketLeft: 0x21,
  KeyI: 0x22, KeyP: 0x23, Enter: 0x24, KeyL: 0x25, KeyJ: 0x26, Quote: 0x27, KeyK: 0x28, Semicolon: 0x29,
  Backslash: 0x2a, Comma: 0x2b, Slash: 0x2c, KeyN: 0x2d, KeyM: 0x2e, Period: 0x2f, Tab: 0x30, Space: 0x31,
  Backquote: 0x32, Backspace: 0x33, Escape: 0x35, MetaRight: 0x36, MetaLeft: 0x37, OSRight: 0x36, OSLeft: 0x37,
  ShiftLeft: 0x38, CapsLock: 0x39, AltLeft: 0x3a, ControlLeft: 0x3b, ShiftRight: 0x3c, AltRight: 0x3d, ControlRight: 0x3e,
  NumpadDecimal: 0x41, NumpadMultiply: 0x43, NumpadAdd: 0x45, NumLock: 0x47, NumpadDivide: 0x4b, NumpadEnter: 0x4c,
  NumpadSubtract: 0x4e, NumpadEqual: 0x51, Numpad0: 0x52, Numpad1: 0x53, Numpad2: 0x54, Numpad3: 0x55, Numpad4: 0x56,
  Numpad5: 0x57, Numpad6: 0x58, Numpad7: 0x59, Numpad8: 0x5b, Numpad9: 0x5c,
  F5: 0x60, F6: 0x61, F7: 0x62, F3: 0x63, F8: 0x64, F9: 0x65, F11: 0x67, F13: 0x69, F14: 0x6b, F10: 0x6d, F12: 0x6f,
  F15: 0x71, Insert: 0x72, Home: 0x73, PageUp: 0x74, Delete: 0x75, F4: 0x76, End: 0x77, F2: 0x78, PageDown: 0x79,
  F1: 0x7a, ArrowLeft: 0x7b, ArrowRight: 0x7c, ArrowDown: 0x7d, ArrowUp: 0x7e, IntlYen: 0x5d, IntlRo: 0x5e,
};

export { dc };
