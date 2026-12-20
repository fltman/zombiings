// Screenshots for the README (npm run screenshots), drawn straight from the game core at 1920x1080.
import { mkdirSync } from 'node:fs';
import qrcode from 'qrcode-generator';
import { Framebuffer } from '../../core/gfx';
import { Renderer, type QRMatrix } from '../../core/renderer';
import { GameWorld, START_DELAY, WIDTH, HEIGHT } from '../../core/world';
import { Bot } from './bot';
import { savePNG } from './png';

const OUT = 'docs/screenshots', NAMES = ['MOA', 'ELIS', 'SAGA', 'OLLE'];
mkdirSync(OUT, { recursive: true });
const fb = new Framebuffer(WIDTH, HEIGHT), r = new Renderer(fb);
const full = (name: string) => savePNG(`${OUT}/${name}.png`, fb.pixels, WIDTH, 0, 0, WIDTH, HEIGHT, 2);

const q = qrcode(0, 'M');
q.addData('http://192.168.1.20:47800/');
q.make();
const n = q.getModuleCount(), bits = new Uint8Array(n * n);
for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) bits[y * n + x] = q.isDark(y, x) ? 1 : 0;
const qr: QRMatrix = { size: n, bits };

r.drawSplash(400);
full('splash');
r.drawLobby([{ name: 'MOA', isHost: true }, { name: 'ELIS', isHost: false }, { name: 'SAGA', isHost: false }, null], qr,
  'http://192.168.1.20:47800/', null, 120, 'tv');
full('lobby');

// A round played by the computer player; markers hidden except for one picked zombie.
const w = new GameWorld(17, [0, 1, 2, 3]), bot = new Bot(17);
const step = () => {
  bot.act(w);
  w.step();
  w.sounds = [];
  w.events = [];
  for (const p of w.players) p!.picked = 99;
};
while (w.tick < START_DELAY + 60 * 38) step();
r.drawWorld(w, NAMES);
full('spel');

// Close-up: four times the pixels around the busiest spot near the factory.
const e = w.layout.exit;
const x0 = Math.max(0, Math.min(WIDTH - 480, e.x - 240)), y0 = Math.max(0, Math.min(HEIGHT - 270, e.y - 190));
savePNG(`${OUT}/narbild.png`, fb.pixels, WIDTH, x0, y0, 480, 270, 4);

while (!w.finished) step();
r.drawResults(w, NAMES, 30, qr);
full('resultat');
console.log(`Skärmdumpar i ${OUT}/`);
