// Draws media/icons/icon.png (128x128) with no dependencies: two "answer cards" side by side.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const N = 128;
const px = new Uint8Array(N * N * 4);
const set = (x, y, [r, g, b, a = 255]) => {
  const i = (y * N + x) * 4;
  const al = a / 255;
  px[i] = Math.round(px[i] * (1 - al) + r * al);
  px[i + 1] = Math.round(px[i + 1] * (1 - al) + g * al);
  px[i + 2] = Math.round(px[i + 2] * (1 - al) + b * al);
  px[i + 3] = Math.max(px[i + 3], a);
};
function rrect(x0, y0, x1, y1, rad, col) {
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const dx = Math.max(x0 + rad - x, 0, x - (x1 - rad - 1));
      const dy = Math.max(y0 + rad - y, 0, y - (y1 - rad - 1));
      if (dx * dx + dy * dy <= rad * rad) set(x, y, col);
    }
}
rrect(0, 0, N, N, 24, [30, 41, 59]);
rrect(16, 22, 60, 106, 8, [56, 189, 248]);
rrect(68, 22, 112, 106, 8, [250, 204, 21]);
for (const [x, c] of [
  [24, [15, 23, 42]],
  [76, [15, 23, 42]],
])
  for (const y of [38, 52, 66]) rrect(x, y, x + (y === 66 ? 18 : 28), y + 6, 3, [...c, 230]);

const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  Buffer.from(px.buffer, y * N * 4, N * 4).copy(raw, y * (N * 4 + 1) + 1);
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (t, d) => {
  const l = Buffer.alloc(4);
  l.writeUInt32BE(d.length);
  const td = Buffer.concat([Buffer.from(t), d]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([l, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8;
ihdr[9] = 6;
mkdirSync('media/icons', { recursive: true });
writeFileSync('media/icons/icon.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('icon written');
