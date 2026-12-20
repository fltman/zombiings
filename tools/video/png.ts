// Minimal PNG writer for tool screenshots.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });

/** Saves RGBA pixels (Uint32, red in the low byte) as a PNG, optionally a crop scaled up `sc` times. */
export function savePNG(path: string, pixels: Uint32Array, width: number, x0 = 0, y0 = 0, w = width, h = pixels.length / width - y0, sc = 1): void {
  const W = w * sc, H = h * sc, raw = Buffer.alloc((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = pixels[(y0 + ((y / sc) | 0)) * width + x0 + ((x / sc) | 0)], o = y * (W * 4 + 1) + 1 + x * 4;
      raw[o] = p & 255; raw[o + 1] = (p >>> 8) & 255; raw[o + 2] = (p >>> 16) & 255; raw[o + 3] = 255;
    }
  }
  const chunk = (t: string, d: Buffer) => {
    const b = Buffer.alloc(12 + d.length);
    b.writeUInt32BE(d.length); b.write(t, 4); d.copy(b, 8);
    let c = -1;
    for (const v of b.subarray(4, 8 + d.length)) c = CRC[(c ^ v) & 255] ^ (c >>> 8);
    b.writeInt32BE(~c, 8 + d.length);
    return b;
  };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(W); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 6;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
