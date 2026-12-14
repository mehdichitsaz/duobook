// DuoBook's encryption, for the browser: X25519 (RFC 7748), ChaCha20-Poly1305 (RFC 8439),
// SHA-256 and HKDF-SHA256 (RFC 5869). It matches DuoKit's Crypto.swift and SecureChannel.swift
// byte for byte (web/test/crypto-test.mjs checks it against Node's own crypto).
//
// Written out here rather than taken from a library, and not WebCrypto's X25519 or ChaCha20,
// because browsers lack ChaCha20-Poly1305 and older ones (some cars') lack X25519.

// MARK: SHA-256 and HMAC, HKDF

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const padded = new Uint8Array(((total + 9 + 63) >> 6) << 6);
  let o = 0;
  for (const p of parts) { padded.set(p, o); o += p.length; }
  padded[total] = 0x80;
  const bits = total * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSHA256(key, ...data) {
  if (key.length > 64) key = sha256(key);
  const k = new Uint8Array(64);
  k.set(key);
  const ipad = k.map((x) => x ^ 0x36), opad = k.map((x) => x ^ 0x5c);
  return sha256(opad, sha256(ipad, ...data));
}

export function hkdf(ikm, salt, info, length) {
  const prk = hmacSHA256(salt.length ? salt : new Uint8Array(32), ikm);
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  for (let i = 0, o = 0; o < length; i++) {
    t = hmacSHA256(prk, t, info, new Uint8Array([i + 1]));
    out.set(t.subarray(0, Math.min(32, length - o)), o);
    o += 32;
  }
  return out;
}

// MARK: X25519

const P = (1n << 255n) - 19n;
const A24 = 121665n;
const mod = (a) => { const r = a % P; return r < 0n ? r + P : r; };

function powMod(b, e) {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

const toBig = (bytes) => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]); return n; };
const fromBig = (n) => { const out = new Uint8Array(32); for (let i = 0; i < 32; i++) { out[i] = Number(n & 0xffn); n >>= 8n; } return out; };

export function x25519(scalar, uBytes) {
  const k = scalar.slice();
  k[0] &= 248; k[31] &= 127; k[31] |= 64;
  const kn = toBig(k);
  const u = uBytes.slice(); u[31] &= 127;
  const x1 = mod(toBig(u));
  let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const kt = (kn >> t) & 1n;
    swap ^= kt;
    if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    swap = kt;
    const A = mod(x2 + z2), AA = (A * A) % P, B = mod(x2 - z2), BB = (B * B) % P, E = mod(AA - BB);
    const C = mod(x3 + z3), D = mod(x3 - z3), DA = (D * A) % P, CB = (C * B) % P;
    x3 = mod((DA + CB) * (DA + CB)); z3 = mod(x1 * mod((DA - CB) * (DA - CB)));
    x2 = (AA * BB) % P; z2 = mod(E * (AA + A24 * E));
  }
  if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
  return fromBig((x2 * powMod(z2, P - 2n)) % P);
}

const BASE = new Uint8Array(32); BASE[0] = 9;

export function x25519KeyPair() {
  const secret = randomBytes(32);
  return { secret, public: x25519(secret, BASE) };
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

// MARK: ChaCha20-Poly1305

function chachaBlock(key32, counter, nonce32, out) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
  s.set(key32, 4); s[12] = counter; s[13] = nonce32[0]; s[14] = nonce32[1]; s[15] = nonce32[2];
  const x = s.slice();
  const qr = (a, b, c, d) => {
    x[a] += x[b]; x[d] ^= x[a]; x[d] = (x[d] << 16) | (x[d] >>> 16);
    x[c] += x[d]; x[b] ^= x[c]; x[b] = (x[b] << 12) | (x[b] >>> 20);
    x[a] += x[b]; x[d] ^= x[a]; x[d] = (x[d] << 8) | (x[d] >>> 24);
    x[c] += x[d]; x[b] ^= x[c]; x[b] = (x[b] << 7) | (x[b] >>> 25);
  };
  for (let i = 0; i < 10; i++) {
    qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
    qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
  }
  for (let i = 0; i < 16; i++) out[i] = (x[i] + s[i]) >>> 0;
}

const words = (bytes) => { const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); const w = new Uint32Array(bytes.length / 4); for (let i = 0; i < w.length; i++) w[i] = v.getUint32(i * 4, true); return w; };

function chacha20(key32, nonce32, counter, input, output) {
  const block = new Uint32Array(16);
  const blockBytes = new Uint8Array(block.buffer);
  for (let o = 0; o < input.length; o += 64, counter++) {
    chachaBlock(key32, counter, nonce32, block);
    const n = Math.min(64, input.length - o);
    for (let i = 0; i < n; i++) output[o + i] = input[o + i] ^ blockBytes[i];
  }
}

// Poly1305 with 16-bit limbs (poly1305-donna-16, as in TweetNaCl).
class Poly1305 {
  constructor(key) {
    this.buffer = new Uint8Array(16); this.r = new Uint16Array(10); this.h = new Uint16Array(10);
    this.pad = new Uint16Array(8); this.leftover = 0; this.fin = 0;
    const t = (i) => key[i] | (key[i + 1] << 8);
    const t0 = t(0), t1 = t(2), t2 = t(4), t3 = t(6), t4 = t(8), t5 = t(10), t6 = t(12), t7 = t(14);
    const r = this.r;
    r[0] = t0 & 0x1fff; r[1] = ((t0 >>> 13) | (t1 << 3)) & 0x1fff; r[2] = ((t1 >>> 10) | (t2 << 6)) & 0x1f03;
    r[3] = ((t2 >>> 7) | (t3 << 9)) & 0x1fff; r[4] = ((t3 >>> 4) | (t4 << 12)) & 0x00ff; r[5] = (t4 >>> 1) & 0x1ffe;
    r[6] = ((t4 >>> 14) | (t5 << 2)) & 0x1fff; r[7] = ((t5 >>> 11) | (t6 << 5)) & 0x1f81;
    r[8] = ((t6 >>> 8) | (t7 << 8)) & 0x1fff; r[9] = (t7 >>> 5) & 0x007f;
    for (let i = 0; i < 8; i++) this.pad[i] = t(16 + i * 2);
  }

  blocks(m, mpos, bytes) {
    const hibit = this.fin ? 0 : 1 << 11;
    const h = this.h, r = this.r, d = new Uint32Array(10);
    while (bytes >= 16) {
      const t = (i) => m[mpos + i] | (m[mpos + i + 1] << 8);
      const t0 = t(0), t1 = t(2), t2 = t(4), t3 = t(6), t4 = t(8), t5 = t(10), t6 = t(12), t7 = t(14);
      h[0] += t0 & 0x1fff; h[1] += ((t0 >>> 13) | (t1 << 3)) & 0x1fff; h[2] += ((t1 >>> 10) | (t2 << 6)) & 0x1fff;
      h[3] += ((t2 >>> 7) | (t3 << 9)) & 0x1fff; h[4] += ((t3 >>> 4) | (t4 << 12)) & 0x1fff; h[5] += (t4 >>> 1) & 0x1fff;
      h[6] += ((t4 >>> 14) | (t5 << 2)) & 0x1fff; h[7] += ((t5 >>> 11) | (t6 << 5)) & 0x1fff;
      h[8] += ((t6 >>> 8) | (t7 << 8)) & 0x1fff; h[9] += (t7 >>> 5) | hibit;
      let c = 0;
      for (let i = 0; i < 10; i++) {
        d[i] = c;
        for (let j = 0; j < 10; j++) {
          d[i] += h[j] * (j <= i ? r[i - j] : 5 * r[i + 10 - j]);
          if (j === 4) { c = d[i] >>> 13; d[i] &= 0x1fff; }
        }
        c += d[i] >>> 13; d[i] &= 0x1fff;
      }
      c = ((c << 2) + c) | 0; c = (c + d[0]) | 0; d[0] = c & 0x1fff; c >>>= 13; d[1] += c;
      for (let i = 0; i < 10; i++) h[i] = d[i];
      mpos += 16; bytes -= 16;
    }
  }

  update(m) {
    let mpos = 0, bytes = m.length;
    if (this.leftover) {
      const want = Math.min(16 - this.leftover, bytes);
      for (let i = 0; i < want; i++) this.buffer[this.leftover + i] = m[mpos + i];
      bytes -= want; mpos += want; this.leftover += want;
      if (this.leftover < 16) return;
      this.blocks(this.buffer, 0, 16); this.leftover = 0;
    }
    if (bytes >= 16) { const want = bytes - (bytes % 16); this.blocks(m, mpos, want); mpos += want; bytes -= want; }
    if (bytes) { for (let i = 0; i < bytes; i++) this.buffer[this.leftover + i] = m[mpos + i]; this.leftover += bytes; }
  }

  finish() {
    const h = this.h, g = new Uint16Array(10);
    if (this.leftover) {
      let i = this.leftover; this.buffer[i++] = 1;
      for (; i < 16; i++) this.buffer[i] = 0;
      this.fin = 1; this.blocks(this.buffer, 0, 16);
    }
    let c = h[1] >>> 13; h[1] &= 0x1fff;
    for (let i = 2; i < 10; i++) { h[i] += c; c = h[i] >>> 13; h[i] &= 0x1fff; }
    h[0] += c * 5; c = h[0] >>> 13; h[0] &= 0x1fff; h[1] += c; c = h[1] >>> 13; h[1] &= 0x1fff; h[2] += c;
    g[0] = h[0] + 5; c = g[0] >>> 13; g[0] &= 0x1fff;
    for (let i = 1; i < 10; i++) { g[i] = h[i] + c; c = g[i] >>> 13; g[i] &= 0x1fff; }
    g[9] -= 1 << 13;
    let mask = (c ^ 1) - 1;
    for (let i = 0; i < 10; i++) g[i] &= mask;
    mask = ~mask;
    for (let i = 0; i < 10; i++) h[i] = (h[i] & mask) | g[i];
    h[0] = (h[0] | (h[1] << 13)) & 0xffff; h[1] = ((h[1] >>> 3) | (h[2] << 10)) & 0xffff;
    h[2] = ((h[2] >>> 6) | (h[3] << 7)) & 0xffff; h[3] = ((h[3] >>> 9) | (h[4] << 4)) & 0xffff;
    h[4] = ((h[4] >>> 12) | (h[5] << 1) | (h[6] << 14)) & 0xffff; h[5] = ((h[6] >>> 2) | (h[7] << 11)) & 0xffff;
    h[6] = ((h[7] >>> 5) | (h[8] << 8)) & 0xffff; h[7] = ((h[8] >>> 8) | (h[9] << 5)) & 0xffff;
    let f = h[0] + this.pad[0]; h[0] = f & 0xffff;
    for (let i = 1; i < 8; i++) { f = (((h[i] + this.pad[i]) | 0) + (f >>> 16)) | 0; h[i] = f & 0xffff; }
    const mac = new Uint8Array(16);
    for (let i = 0; i < 8; i++) { mac[i * 2] = h[i] & 0xff; mac[i * 2 + 1] = h[i] >>> 8; }
    return mac;
  }
}

function polyTag(key32, nonce32, aad, ciphertext) {
  const block = new Uint32Array(16);
  chachaBlock(key32, 0, nonce32, block);
  const poly = new Poly1305(new Uint8Array(block.buffer).slice(0, 32));
  const pad16 = (n) => new Uint8Array((16 - (n % 16)) % 16);
  poly.update(aad); poly.update(pad16(aad.length));
  poly.update(ciphertext); poly.update(pad16(ciphertext.length));
  const lens = new Uint8Array(16);
  const v = new DataView(lens.buffer);
  v.setUint32(0, aad.length, true); v.setUint32(8, ciphertext.length % 0x100000000, true);
  v.setUint32(12, Math.floor(ciphertext.length / 0x100000000), true);
  poly.update(lens);
  return poly.finish();
}

/** Seals `plaintext`: ciphertext followed by the 16-byte tag (CryptoKit's ChaChaPoly, no AAD). */
export function chachaPolySeal(key, nonce, plaintext, aad = new Uint8Array(0)) {
  const k = words(key), n = words(nonce);
  const out = new Uint8Array(plaintext.length + 16);
  chacha20(k, n, 1, plaintext, out);
  out.set(polyTag(k, n, aad, out.subarray(0, plaintext.length)), plaintext.length);
  return out;
}

/** Opens a sealed record, or returns null when it's been tampered with (or the key is wrong). */
export function chachaPolyOpen(key, nonce, sealed, aad = new Uint8Array(0)) {
  if (sealed.length < 16) return null;
  const k = words(key), n = words(nonce);
  const ct = sealed.subarray(0, sealed.length - 16), tag = sealed.subarray(sealed.length - 16);
  const want = polyTag(k, n, aad, ct);
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= want[i] ^ tag[i];
  if (diff) return null;
  const out = new Uint8Array(ct.length);
  chacha20(k, n, 1, ct, out);
  return out;
}

// MARK: DuoBook's handshake pieces (Crypto.swift)

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };

export function transcript(clientHello, hostHello) {
  return sha256(utf8("duobook-transcript-v1"), u32(clientHello.length), clientHello, u32(hostHello.length), hostHello);
}

/** (send, receive) keys for the client (the browser). `psk` is the 32-byte pairing secret, or null while pairing. */
export function sessionKeys(shared, psk, transcriptHash) {
  const okm = hkdf(shared, psk ?? new Uint8Array(32), new Uint8Array([...utf8("duobook-keys-v1"), ...transcriptHash]), 64);
  return { send: okm.slice(0, 32), receive: okm.slice(32, 64) };
}

export function pairingCode(shared, transcriptHash) {
  const k = hkdf(shared, utf8("duobook-sas"), transcriptHash, 8);
  let v = 0n;
  for (const b of k) v = (v << 8n) | BigInt(b);
  return (v % 1000000n).toString().padStart(6, "0");
}

export function roomID(hostID) {
  return hex(sha256(utf8(`duobook-room:${hostID}`))).slice(0, 32);
}

/** The relay room a Mac listens on while it shows a browser pairing code (HostEngine). */
export function pairingRoom(code) {
  return "pair-" + hex(sha256(utf8(`duobook-browser-pair:${code}`))).slice(0, 32);
}

/**
 * The relay room for a browser pairing approved on the iPhone (DuoCrypto.browserQRRoom): the page
 * waits here, and the Mac joins once the iPhone has scanned the QR code with `token`.
 */
export function qrRoom(token) {
  return "pair-" + hex(sha256(utf8(`duobook-browser-qr:${hex(token)}`))).slice(0, 32);
}

/** ChaCha20-Poly1305 records with implicit nonces counting up from 0 in each direction (RecordCipher). */
export class RecordCipher {
  constructor(sendKey, receiveKey) {
    this.sendKey = sendKey; this.receiveKey = receiveKey; this.sent = 0; this.received = 0;
  }

  static nonce(counter) {
    const n = new Uint8Array(12);
    const v = new DataView(n.buffer);
    v.setUint32(4, Math.floor(counter / 0x100000000)); v.setUint32(8, counter >>> 0);
    return n;
  }

  seal(plaintext) { return chachaPolySeal(this.sendKey, RecordCipher.nonce(this.sent++), plaintext); }

  open(record) {
    const plain = chachaPolyOpen(this.receiveKey, RecordCipher.nonce(this.received), record);
    if (plain) this.received++;
    return plain;
  }
}

export { hex, utf8 };
