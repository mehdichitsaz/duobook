// Checks web/duocrypto.js against Node's own crypto: node web/test/crypto-test.mjs
import nodeCrypto from "node:crypto";
import * as dc from "../duocrypto.js";

let failures = 0;
const eq = (a, b, what) => { if (Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0) { failures++; console.log("FAIL", what); } };
const rnd = (n) => new Uint8Array(nodeCrypto.randomBytes(n));

for (let i = 0; i < 300; i++) {
  const n = i < 70 ? i : Math.floor(Math.random() * 5000);
  const parts = [rnd(n), rnd(i % 7)];
  eq(dc.sha256(...parts), nodeCrypto.createHash("sha256").update(Buffer.concat(parts)).digest(), `sha256 ${n}`);
  const key = rnd(i % 90), msg = rnd(n);
  eq(dc.hmacSHA256(key, msg), nodeCrypto.createHmac("sha256", key).update(msg).digest(), `hmac ${n}`);
}
for (let i = 0; i < 50; i++) {
  const ikm = rnd(32), salt = rnd(i % 2 ? 32 : 11), info = rnd(i), len = 1 + (i * 7) % 90;
  eq(dc.hkdf(ikm, salt, info, len), new Uint8Array(nodeCrypto.hkdfSync("sha256", ikm, salt, info, len)), `hkdf ${i}`);
}
// X25519: shared secrets agree with Node's.
for (let i = 0; i < 20; i++) {
  const mine = dc.x25519KeyPair();
  const theirs = nodeCrypto.generateKeyPairSync("x25519");
  const theirRaw = new Uint8Array(theirs.publicKey.export({ format: "jwk" }).x.length ? Buffer.from(theirs.publicKey.export({ format: "jwk" }).x, "base64url") : []);
  const myNodeKey = nodeCrypto.createPrivateKey({ key: { kty: "OKP", crv: "X25519", d: Buffer.from(mine.secret).toString("base64url"), x: Buffer.from(mine.public).toString("base64url") }, format: "jwk" });
  const nodeShared = nodeCrypto.diffieHellman({ privateKey: theirs.privateKey, publicKey: nodeCrypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: Buffer.from(mine.public).toString("base64url") }, format: "jwk" }) });
  eq(dc.x25519(mine.secret, theirRaw), nodeShared, `x25519 ${i}`);
  // My public key is the one Node derives from my secret.
  eq(mine.public, Buffer.from(myNodeKey.export({ format: "jwk" }).x, "base64url"), `x25519 public ${i}`);
}
// RFC 7748 test vector.
const h = (s) => new Uint8Array(Buffer.from(s, "hex"));
eq(dc.x25519(h("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"), h("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c")),
   h("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552"), "rfc7748");
// ChaCha20-Poly1305 against Node, both ways, with and without AAD.
for (let i = 0; i < 400; i++) {
  const key = rnd(32), nonce = rnd(12), n = i < 140 ? i : Math.floor(Math.random() * 70000), msg = rnd(n), aad = rnd(i % 3 ? 0 : i % 40);
  const c = nodeCrypto.createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  if (aad.length) c.setAAD(aad, { plaintextLength: n });
  const want = Buffer.concat([c.update(msg), c.final(), c.getAuthTag()]);
  const got = dc.chachaPolySeal(key, nonce, msg, aad);
  eq(got, want, `seal ${n}`);
  eq(dc.chachaPolyOpen(key, nonce, got, aad) ?? [1], msg, `open ${n}`);
  if (n > 0) { const bad = got.slice(); bad[Math.floor(Math.random() * bad.length)] ^= 1; if (dc.chachaPolyOpen(key, nonce, bad, aad) !== null) { failures++; console.log("FAIL tamper"); } }
}
// Speed: a 1 MB video frame.
const big = rnd(1 << 20), k = rnd(32), nn = rnd(12);
let t = performance.now();
for (let i = 0; i < 20; i++) dc.chachaPolyOpen(k, nn, dc.chachaPolySeal(k, nn, big));
console.log(`chacha20-poly1305: ${(40 / ((performance.now() - t) / 1000)).toFixed(0)} MB/s`);
t = performance.now();
for (let i = 0; i < 5; i++) dc.x25519KeyPair();
console.log(`x25519: ${((performance.now() - t) / 5).toFixed(1)} ms`);
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
