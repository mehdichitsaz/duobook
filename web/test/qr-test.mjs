// Writes QR codes as PNGs for macOS to read back (web/test/qr-check.swift):
//   node web/test/qr-test.mjs <dir> && swift web/test/qr-check.swift <dir>
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { qrMatrix } from "../qr.js";

const dir = process.argv[2];
const token = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const samples = [
  "a",
  "duobook://browser?t=" + token + "&n=Tesla",
  "duobook://browser?t=" + token + "&n=" + encodeURIComponent("Chrome on Windows"),
  "duobook://browser?t=" + token + "&n=" + encodeURIComponent("Voiture — Model Y 🚗"),
  "duobook://browser?t=" + token + "&n=" + encodeURIComponent("ي".repeat(60)),
  "x".repeat(150),
  "y".repeat(300),
];

function png(matrix, scale = 8) {
  const n = (matrix.length + 8) * scale;
  const rows = [];
  for (let y = 0; y < n; y++) {
    const row = Buffer.alloc(1 + n);
    for (let x = 0; x < n; x++) {
      const mx = Math.floor(x / scale) - 4, my = Math.floor(y / scale) - 4;
      const dark = mx >= 0 && my >= 0 && mx < matrix.length && my < matrix.length && matrix[my][mx];
      row[1 + x] = dark ? 0 : 255;
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    let c = ~0;
    for (const b of td) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(~c >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n, 0);
  ihdr.writeUInt32BE(n, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
                        chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

samples.forEach((text, i) => {
  const m = qrMatrix(text);
  writeFileSync(`${dir}/${i}.png`, png(m));
  writeFileSync(`${dir}/${i}.txt`, text);
  console.log(i, `version ${(m.length - 17) / 4}`, `${new TextEncoder().encode(text).length} bytes`);
});
