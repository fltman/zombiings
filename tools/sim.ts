// Headless test: simulates rounds, measures balance and renders screenshots to PNG.
// Run with `npm run sim -- <output dir>`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { Framebuffer } from '../core/gfx';
import { Renderer } from '../core/renderer';
import { GameWorld, Skill, START_DELAY, WIDTH } from '../core/world';

const out = process.argv[2] ?? 'dist/sim';
mkdirSync(out, { recursive: true });

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function savePNG(fb: Framebuffer, path: string, scale = 1): void {
  const w = fb.width * scale, h = fb.height * scale;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const src = ((y / scale) | 0) * fb.width + ((x / scale) | 0);
      raw.set(fb.bytes.subarray(src * 4, src * 4 + 4), y * (w * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  writeFileSync(path, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const fb = new Framebuffer(960, 540);
const r = new Renderer(fb);
const names = ['ANDERS', 'MOA', 'LISA', 'OLLE'];

// Balance: passive players, and a bot that only bashes out through the inner crypt wall.
for (const mode of ['passiv', 'gnagare ut'] as const) {
  let saved = 0, dead = 0, n = 0, quick = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const w = new GameWorld(seed, [0, 1, 2, 3]);
    const opened = new Set<number>();
    while (!w.finished) {
      if (mode !== 'passiv') {
        for (let s = 0; s < 4; s++) {
          if (opened.has(s)) continue;
          const p = w.players[s]!;
          const inward = p.crypt.x < WIDTH / 2 ? 1 : -1;
          const z = w.zombies.find((z) => z.owner === s && z.state === 'walking' && z.dir === inward && Math.abs(z.x - (p.crypt.x + inward * 36)) <= 1);
          if (z) {
            w.setCursor(s, z.x, z.y - 10);
            w.select(s, Skill.Gnag);
            if (w.apply(s)) opened.add(s);
          }
        }
      }
      w.step();
  w.sounds.length = 0;
      w.sounds.length = 0;
      w.events = [];
    }
    if (w.tick < 60 * 60) quick++;
    for (const p of w.players) { saved += p!.saved; dead += p!.dead; n += 20; }
  }
  console.log(`${mode}: räddade ${saved}, döda ${dead}, fast ${n - saved - dead} av ${n}; snabba utplåningar: ${quick}`);
}

// Screenshots from a round with random players.
let rs = 12345;
const rand = (n: number) => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs % n; };
const w = new GameWorld(1, [0, 1, 2, 3]);
const shots = new Map([[60, 'game0'], [START_DELAY + 60 * 20, 'game1'], [60 * 70, 'game2']]);
while (!w.finished) {
  if (w.tick % 40 === 0) {
    for (let s = 0; s < 4; s++) {
      const mine = w.zombies.filter((z) => z.owner === s && z.isActive);
      if (!mine.length) continue;
      const z = mine[rand(mine.length)];
      w.setCursor(s, z.x, z.y - 10);
      w.select(s, rand(5) as Skill);
      if (rand(3) === 0) w.apply(s);
    }
  }
  w.step();
  w.events = [];
  const shot = shots.get(w.tick);
  if (shot) { r.drawWorld(w, names); savePNG(fb, `${out}/${shot}.png`); }
}
r.drawResults(w, names, 30);
savePNG(fb, `${out}/results.png`);

r.drawLobby([{ name: 'ANDERS', isHost: true }, { name: 'MOA', isHost: false }, null, null], null, '', null, 40, 'tv');
savePNG(fb, `${out}/lobby.png`);

// Render cost.
const t0 = performance.now();
for (let i = 0; i < 300; i++) r.drawWorld(w, names);
console.log(`rendering: ${((performance.now() - t0) / 300).toFixed(2)} ms/bild`);
