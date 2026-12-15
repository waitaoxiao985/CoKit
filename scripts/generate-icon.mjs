import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Generate a clean 256x256 PNG icon + Windows ICO container (no external deps)
const SIZE = 256;
const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function mix(a, b, t) {
  return Math.round(a + (b - a) * t);
}

for (let y = 0; y < SIZE; y += 1) {
  const rowStart = y * (1 + SIZE * 4);
  raw[rowStart] = 0; // filter: None
  for (let x = 0; x < SIZE; x += 1) {
    const idx = rowStart + 1 + x * 4;
    // Rounded square mask (squircle-ish)
    const cx = x - SIZE / 2 + 0.5;
    const cy = y - SIZE / 2 + 0.5;
    const r = 112;
    const corner = 44;
    const qx = Math.abs(cx) - (r - corner);
    const qy = Math.abs(cy) - (r - corner);
    const dist =
      Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - corner;

    if (dist > 1) {
      raw[idx] = 0;
      raw[idx + 1] = 0;
      raw[idx + 2] = 0;
      raw[idx + 3] = 0;
      continue;
    }

    const alpha = dist <= 0 ? 255 : Math.round((1 - dist) * 255);
    const t = clamp((x + y) / (SIZE * 2), 0, 1);

    // Dark obsidian slate gradient background
    let red = mix(15, 24, t);
    let green = mix(23, 35, t);
    let blue = mix(34, 48, t);

    // Subtle emerald-cyan ring + inward compression chevrons
    const radial = Math.hypot(cx, cy);
    const onRing = Math.abs(radial - 74) < 7 && (Math.abs(cx) > 20 || Math.abs(cy) > 20);
    // Left inward arrow (> pointing right toward center)
    const leftArrow =
      Math.abs(Math.abs(cy) - Math.max(0, -cx - 18)) < 8 && cx >= -64 && cx <= -18 && Math.abs(cy) <= 36;
    // Right inward arrow (< pointing left toward center)
    const rightArrow =
      Math.abs(Math.abs(cy) - Math.max(0, cx - 18)) < 8 && cx <= 64 && cx >= 18 && Math.abs(cy) <= 36;
    // Center compact core dot
    const core = radial < 13;

    if (onRing || leftArrow || rightArrow || core) {
      const gt = clamp((x - 40) / 176, 0, 1);
      red = mix(34, 56, gt);
      green = mix(197, 189, gt);
      blue = mix(94, 248, gt);
    }

    raw[idx] = red;
    raw[idx + 1] = green;
    raw[idx + 2] = blue;
    raw[idx + 3] = alpha;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// Wrap PNG inside a valid Vista+ 256x256 ICO header
const icoHeader = Buffer.alloc(6 + 16);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type: icon
icoHeader.writeUInt16LE(1, 4); // count: 1
icoHeader[6] = 0; // width: 256
icoHeader[7] = 0; // height: 256
icoHeader[8] = 0; // color palette
icoHeader[9] = 0; // reserved
icoHeader.writeUInt16LE(1, 10); // color planes
icoHeader.writeUInt16LE(32, 12); // bpp
icoHeader.writeUInt32LE(png.length, 14); // size
icoHeader.writeUInt32LE(22, 18); // offset

const ico = Buffer.concat([icoHeader, png]);

mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
writeFileSync('build/icon.ico', ico);
console.log('[CoKit] Generated build/icon.png and build/icon.ico');
