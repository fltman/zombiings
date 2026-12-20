// Draws the game's icons with its own pixel graphics (npm run icon):
//  - the Apple TV app icon as a layered image stack (back: night sky, middle: zombies, front: title),
//  - the Top Shelf images,
//  - a square icon for the web page and the phone page.
// Everything is drawn small and scaled up with whole-pixel blocks, so it stays crisp retro pixels.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { Font, Framebuffer, PlayerColors, Sprites, rgb, zombiePalette, type Pixel } from '../core/gfx';
import { makeBackground } from '../core/level';
import { drawLogo, logoWidth } from '../core/logo';
import { Renderer } from '../core/renderer';

const root = join(dirname(process.argv[1]), '..');
const GREEN = rgb(132, 214, 92);
const SHADOW = rgb(16, 8, 24);

// ---- PNG ---------------------------------------------------------------------------------------

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** Writes the framebuffer scaled up `scale` times. `opaque` fills transparent pixels with black. */
function savePNG(fb: Framebuffer, path: string, scale: number, opaque: boolean): void {
  const w = fb.width * scale, h = fb.height * scale;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    for (let x = 0; x < w; x++) {
      const src = (((y / scale) | 0) * fb.width + ((x / scale) | 0)) * 4;
      const o = row + 1 + x * 4;
      raw.set(fb.bytes.subarray(src, src + 4), o);
      if (opaque) raw[o + 3] = 255;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

function json(path: string, obj: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(obj, null, 2) + '\n');
}

// ---- Layers ------------------------------------------------------------------------------------

function back(W: number, H: number, moonX: number): Framebuffer {
  const fb = new Framebuffer(W, H);
  fb.pixels.set(makeBackground(W, H, 4242, moonX));
  return fb;
}

/** The four zombies, one per player colour, walking toward the middle. */
function zombies(fb: Framebuffer, cx: number, feetY: number, scale: number, gap: number): void {
  const w = 12 * scale, total = 4 * w + 3 * gap;
  const pose = [Sprites.walkA, Sprites.walkB, Sprites.walkB, Sprites.walkA];
  for (let i = 0; i < 4; i++) {
    const x = Math.round(cx - total / 2 + i * (w + gap));
    fb.draw(pose[i], x, feetY - 20 * scale, zombiePalette(PlayerColors.main[i]), i >= 2, scale);
  }
}

/** The logo, as large as fits in `maxWidth`. */
function title(fb: Framebuffer, cx: number, y: number, maxWidth: number): void {
  let s = 1;
  while (logoWidth(s + 1) <= maxWidth) s++;
  drawLogo(fb, cx, y, s);
}

/** Flattens layers into one image (for the Top Shelf and the square icons). */
function flatten(...layers: Framebuffer[]): Framebuffer {
  const out = new Framebuffer(layers[0].width, layers[0].height);
  for (const l of layers) for (let i = 0; i < l.pixels.length; i++) if (l.pixels[i] !== 0) out.pixels[i] = l.pixels[i];
  return out;
}

// ---- Apple TV ------------------------------------------------------------------------------------

const xc = join(root, 'AppleTV/Assets.xcassets');
const brand = join(xc, 'App Icon & Top Shelf Image.brandassets');
const info = { author: 'xcode', version: 1 };

/** One layered icon: drawn at a base size, saved at the given scales (scale → PNG multiplier). */
function imageStack(name: string, W: number, H: number, outputs: [string, number][]): void {
  const dir = join(brand, `${name}.imagestack`);
  const b = back(W, H, -1000); // no moon: the logo fills the top
  const m = new Framebuffer(W, H);
  zombies(m, W / 2, Math.round(H * 0.88), Math.max(1, Math.round(H / 68)), Math.round(W / 22));
  const f = new Framebuffer(W, H);
  title(f, W / 2, Math.round(H * 0.12), W * 0.86);
  const layers: [string, Framebuffer][] = [['Front', f], ['Middle', m], ['Back', b]];
  json(join(dir, 'Contents.json'), { info, layers: layers.map(([l]) => ({ filename: `${l}.imagestacklayer` })) });
  for (const [l, fb] of layers) {
    const lname = l.toLowerCase();
    json(join(dir, `${l}.imagestacklayer/Contents.json`), { info });
    const images = outputs.map(([scale, mult]) => {
      const file = `${lname}${scale === '1x' ? '' : '@' + scale}.png`;
      savePNG(fb, join(dir, `${l}.imagestacklayer/Content.imageset`, file), mult, l === 'Back');
      return { filename: file, idiom: 'tv', scale };
    });
    json(join(dir, `${l}.imagestacklayer/Content.imageset/Contents.json`), { images, info });
  }
}

function topShelf(name: string, W: number, H: number): void {
  const dir = join(brand, `${name}.imageset`);
  const b = back(W, H, W * 0.93);
  const z = new Framebuffer(W, H);
  zombies(z, W / 2, Math.round(H * 0.92), 2, 18);
  const t = new Framebuffer(W, H);
  title(t, W / 2, Math.round(H * 0.12), 372);
  Font.drawCentered(t, 'UPP TILL FYRA SPELARE  -  MOBILEN ÄR HANDKONTROLLEN', W / 2, Math.round(H * 0.5), rgb(226, 214, 190), 1, SHADOW);
  const img = flatten(b, z, t);
  savePNG(img, join(dir, 'topshelf.png'), 4, true);
  savePNG(img, join(dir, 'topshelf@2x.png'), 8, true);
  json(join(dir, 'Contents.json'), {
    images: [
      { filename: 'topshelf.png', idiom: 'tv', scale: '1x' },
      { filename: 'topshelf@2x.png', idiom: 'tv', scale: '2x' },
    ],
    info,
  });
}

json(join(xc, 'Contents.json'), { info });
json(join(brand, 'Contents.json'), {
  assets: [
    { filename: 'App Icon - App Store.imagestack', idiom: 'tv', role: 'primary-app-icon', size: '1280x768' },
    { filename: 'App Icon.imagestack', idiom: 'tv', role: 'primary-app-icon', size: '400x240' },
    { filename: 'Top Shelf Image Wide.imageset', idiom: 'tv', role: 'top-shelf-image-wide', size: '2320x720' },
    { filename: 'Top Shelf Image.imageset', idiom: 'tv', role: 'top-shelf-image', size: '1920x720' },
  ],
  info,
});
imageStack('App Icon', 200, 120, [['1x', 2], ['2x', 4]]); // 400x240 and 800x480
imageStack('App Icon - App Store', 320, 192, [['1x', 4]]); // 1280x768
topShelf('Top Shelf Image', 480, 180); // 1920x720 (@2x 3840x1440)
topShelf('Top Shelf Image Wide', 580, 180); // 2320x720 (@2x 4640x1440)

// Launch image: the splash screen's night sky without the logo, so the logo drops in seamlessly
// when the game takes over.
{
  const fb = new Framebuffer(960, 540);
  const r = new Renderer(fb);
  r.drawSplash(-1000); // before any letter has appeared
  const dir = join(xc, 'LaunchImage.imageset');
  savePNG(fb, join(dir, 'launch.png'), 2, true);
  savePNG(fb, join(dir, 'launch@2x.png'), 4, true);
  json(join(dir, 'Contents.json'), {
    images: [{ filename: 'launch.png', idiom: 'tv', scale: '1x' }, { filename: 'launch@2x.png', idiom: 'tv', scale: '2x' }],
    info,
  });
}

// ---- Web and phone -------------------------------------------------------------------------------

/** A square icon: a zombie in front of the moon on a night sky. */
function square(): Framebuffer {
  const S = 36;
  const fb = new Framebuffer(S, S);
  const top = [12, 8, 30], bottom = [58, 28, 70];
  for (let y = 0; y < S; y++) {
    const t = y / (S - 1);
    fb.fillRect(0, y, S, 1, rgb(top[0] + (bottom[0] - top[0]) * t, top[1] + (bottom[1] - top[1]) * t, top[2] + (bottom[2] - top[2]) * t));
  }
  for (const [x, y] of [[3, 4], [10, 2], [5, 13], [31, 22], [2, 22], [14, 7]]) fb.set(x, y, rgb(220, 214, 240));
  const mx = 25, my = 11, mr = 8;
  for (let y = my - mr; y <= my + mr; y++)
    for (let x = mx - mr; x <= mx + mr; x++) {
      if ((x - mx) ** 2 + (y - my) ** 2 > mr * mr) continue;
      const crater = (x - mx + 3) ** 2 + (y - my + 2) ** 2 < 5 || (x - mx - 3) ** 2 + (y - my - 3) ** 2 < 3;
      fb.set(x, y, crater ? rgb(200, 194, 160) : rgb(232, 226, 190));
    }
  fb.fillRect(0, S - 4, S, 4, rgb(60, 150, 50));
  fb.fillRect(0, S - 4, S, 1, rgb(132, 214, 92));
  fb.draw(Sprites.walkA, 4, S - 24, zombiePalette(PlayerColors.main[0]), false, 1);
  return fb;
}
const sq = square();
savePNG(sq, join(root, 'web/public/icon.png'), 5, true); // 180x180: favicon and iPhone home screen
console.log('Ikoner skapade: AppleTV/Assets.xcassets och web/public/icon.png');
