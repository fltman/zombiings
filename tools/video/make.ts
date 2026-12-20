// Product video with real gameplay (npm run video). Plays rounds with a computer player, finds a good
// moment for each skill, renders 1920x1080 at 60 fps straight from the game core, puts the phone
// controller in a picture-in-picture, mixes the game's own sounds, the music and the speaker
// (dist/video/vo, made by npm run video:vo) and writes dist/video/zombiings.mp4.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import qrcode from 'qrcode-generator';
import { Font, Framebuffer, PlayerColors, rgb, type Pixel } from '../../core/gfx';
import { Renderer, type QRMatrix, type SlotInfo } from '../../core/renderer';
import { GameWorld, Skill, START_DELAY, WIDTH, HEIGHT, type SfxName, type Zombie } from '../../core/world';
import { drawLogo } from '../../core/logo';
import { Bot } from './bot';

const OW = 1920, OH = 1080, FPS = 60, RATE = 48000;
const SEED = 17;
const NAMES = ['MOA', 'ELIS', 'SAGA', 'OLLE'];
const OUT = 'dist/video';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WHITE = rgb(255, 255, 255), SHADOW = rgb(16, 8, 24), GREEN = rgb(132, 214, 92), GOLD = rgb(255, 236, 140);
mkdirSync(`${OUT}/phone`, { recursive: true });

// ---- Helpers ---------------------------------------------------------------------------------

function duration(file: string): number {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.toString().trim());
}

/** Copies an object graph keeping classes, so a running world can be tried out and thrown away. */
function deepClone<T>(v: T, seen = new Map<unknown, unknown>()): T {
  if (v === null || typeof v !== 'object') return v;
  if (seen.has(v)) return seen.get(v) as T;
  if (ArrayBuffer.isView(v)) return (v as unknown as Uint8Array).slice() as unknown as T;
  if (v instanceof Set) return new Set([...v].map((x) => deepClone(x, seen))) as T;
  if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, deepClone(x, seen)])) as T;
  if (Array.isArray(v)) {
    const a: unknown[] = [];
    seen.set(v, a);
    for (const x of v) a.push(deepClone(x, seen));
    return a as T;
  }
  const o = Object.create(Object.getPrototypeOf(v));
  seen.set(v, o);
  for (const k of Object.keys(v as object)) o[k] = deepClone((v as Record<string, unknown>)[k], seen);
  return o;
}

class Run {
  w: GameWorld;
  bot: Bot;
  /** Slots whose picks are shown on the TV; the bot's constant picking would clutter the picture. */
  shown = new Set<number>();
  /** A zombie (by id) that gets the pick marker. */
  focus = -1;
  constructor(seed = SEED, skip: number[] = []) {
    this.w = new GameWorld(seed, [0, 1, 2, 3]);
    this.bot = new Bot(seed, [0, 1, 2, 3], new Set(skip));
  }
  /** One tick; returns the sounds it made. */
  step(before?: (w: GameWorld) => void): SfxName[] {
    this.bot.act(this.w);
    before?.(this.w);
    this.w.step();
    for (const p of this.w.players) {
      if (!p || this.shown.has(p.slot)) continue;
      const f = this.focus >= 0 ? this.w.zombies.find((z) => z.id === this.focus && z.owner === p.slot) : undefined;
      if (f) { if (p.picked !== f.num) p.pickTick = this.w.tick; p.picked = f.num; } else p.picked = 99;
    }
    const s = this.w.sounds;
    this.w.sounds = [];
    this.w.events = [];
    return s;
  }
  to(tick: number): this {
    while (this.w.tick < tick && !this.w.finished) this.step();
    return this;
  }
  clone(): Run {
    const r = Object.create(Run.prototype) as Run;
    r.w = deepClone(this.w);
    r.bot = deepClone(this.bot);
    r.shown = new Set(this.shown);
    r.focus = this.focus;
    return r;
  }
}

function give(w: GameWorld, z: Zombie, skill: Skill): boolean {
  const p = w.players[z.owner]!;
  p.inventory[skill] = Math.max(1, p.inventory[skill]);
  p.picked = z.num;
  p.pickTick = w.tick;
  return w.useOnPicked(z.owner, skill);
}

const byId = (w: GameWorld, id: number) => w.zombies.find((z) => z.id === id);

// ---- Finding a good moment for each skill ----------------------------------------------------

interface Moment { tick: number; id: number; skill: Skill; score: number }

function findMoment(skill: Skill, from: number, to: number, watch: number): Moment {
  const run = new Run();
  let best: Moment = { tick: 0, id: 0, skill, score: -1 };
  for (let T = from; T <= to; T += 90) {
    run.to(T);
    const cands = run.w.zombies.filter((z) => z.isActive && z.state === 'walking' && z.bombTimer === 0
      && z.x > 140 && z.x < WIDTH - 140 && z.y > 110 && z.y < HEIGHT - 110);
    for (const c of cands.slice(0, 14)) {
      const trial = run.clone();
      const z0 = byId(trial.w, c.id)!;
      if (skill === Skill.Svepning && z0.floater) continue;
      if (skill === Skill.Klattra && z0.climber) continue;
      const startX = z0.x, startY = z0.y, terrainBefore = countSolid(trial.w);
      const killedBefore = trial.w.players.reduce((n, p) => n + p!.dead, 0);
      if (!give(trial.w, z0, skill)) continue;
      let climbed = 0, maxFall = 0, minY = startY, alive = true, exploded = false;
      for (let k = 0; k < watch; k++) {
        trial.step();
        const z = byId(trial.w, c.id);
        if (!z || !z.isActive) { alive = false; if (skill !== Skill.Bomb) break; exploded = true; continue; }
        if (z.state === 'climbing') climbed++;
        maxFall = Math.max(maxFall, z.fall);
        minY = Math.min(minY, z.y);
      }
      const z = byId(trial.w, c.id);
      let score = -1;
      const moved = z ? Math.abs(z.x - startX) : 0, down = z ? z.y - startY : 0;
      switch (skill) {
        case Skill.Grav: score = alive && down >= 40 ? down : -1; break;
        case Skill.Bro: score = alive && z!.bricks >= 9 ? z!.bricks * 10 + (startY - z!.y) : -1; break;
        case Skill.Klattra: score = alive && climbed > 20 && startY - minY >= 30 ? startY - minY : -1; break;
        case Skill.Svepning: score = alive && maxFall >= 110 ? maxFall : -1; break;
        case Skill.Hacka: score = alive && moved >= 36 && down >= 14 ? moved + down : -1; break;
        case Skill.Bomb: {
          const kills = trial.w.players.reduce((n, p) => n + p!.dead, 0) - killedBefore - 1;
          score = exploded ? (terrainBefore - countSolid(trial.w)) / 40 + kills * 6 : -1;
          break;
        }
      }
      if (score > best.score) best = { tick: T, id: c.id, skill, score };
    }
  }
  if (best.score < 0) throw new Error(`hittade inget bra tillfälle för förmåga ${skill}`);
  return best;
}

function countSolid(w: GameWorld): number {
  let n = 0;
  for (const m of w.terrain.mat) if (m) n++;
  return n;
}

// ---- Drawing the output frame ----------------------------------------------------------------

const game = new Framebuffer(WIDTH, HEIGHT);
const renderer = new Renderer(game);
const out = new Framebuffer(OW, OH);

/** Shows the game screen scaled up: zoom 1 is the whole level, 2 shows a quarter of it, at (cx, cy). */
function blit(cx: number, cy: number, zoom: number): void {
  const vw = WIDTH / zoom, vh = HEIGHT / zoom;
  const left = Math.max(0, Math.min(WIDTH - vw, cx - vw / 2)), top = Math.max(0, Math.min(HEIGHT - vh, cy - vh / 2));
  const s = (OW / WIDTH) * zoom;
  const xs = new Int32Array(OW);
  for (let x = 0; x < OW; x++) xs[x] = Math.min(WIDTH - 1, Math.floor(left + x / s));
  const src = game.pixels, dst = out.pixels;
  let lastRow = -1;
  for (let y = 0; y < OH; y++) {
    const sy = Math.min(HEIGHT - 1, Math.floor(top + y / s));
    const o = y * OW;
    if (sy === lastRow) { dst.copyWithin(o, o - OW, o); continue; }
    lastRow = sy;
    const r = sy * WIDTH;
    for (let x = 0; x < OW; x++) dst[o + x] = src[r + xs[x]];
  }
}

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - (1 - t) ** 3);

/** A big pixel-font caption that slides up from the bottom. */
function caption(text: string, color: Pixel, f: number, sub?: string): void {
  const k = ease(f / 12), scale = 8, h = sub ? 150 : 110;
  const y = OH - Math.round(h * k) + 20;
  out.shadeRect(0, y - 20, OW, OH - y + 20);
  Font.drawCentered(out, text, OW / 2, y, color, scale, SHADOW);
  if (sub) Font.drawCentered(out, sub, OW / 2, y + 72, rgb(226, 214, 190), 3, SHADOW);
}

// ---- The phone in the picture ----------------------------------------------------------------

interface PhoneState {
  z: string; f: string; inv: number[]; picked: number; saved: number; time: number; hit: number; finger: number;
}
const PHONE_W = 420, PHONE_H = 909; // drawn from a 390x844 page at 2x
let phoneLayout: { cells: number[][]; skills: number[][] } | null = null;
const phoneImages = new Map<string, Uint32Array>();

function phonePage(st: PhoneState | null): string {
  let html = readFileSync('phone/controller.html', 'utf8').replace('__WSPORT__', '1').replace(/\nconnect\(\);\n<\/script>/, '\n</script>');
  const color = PlayerColors.hex[phoneSlot];
  const js = st
    ? `render(${JSON.stringify({ t: 'state', phase: 'playing', name: NAMES[phoneSlot], color, colorName: '', host: true, players: [],
        inv: st.inv, saved: st.saved, time: st.time, z: st.z, f: st.f, pick: st.picked })});
       picked=${st.picked}; cantSince.fill(1); drawGrid(); ${st.hit >= 0 ? `skillBtns[${st.hit}].classList.add('hit');` : ''}`
    : `render({t:'state',phase:'playing',name:'X',color:'${color}',colorName:'',host:true,players:[],inv:[1,1,1,1,1,1,1,1],z:'rrrrrrrrrrrrrrrrrrrr',f:''});
       const R=e=>{const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]};
       document.body.insertAdjacentHTML('beforeend','<pre id=layout>'+JSON.stringify({cells:cells.map(R),skills:skillBtns.map(R)})+'</pre>');`;
  // The same page height for the layout probe and the screenshots, whatever window Chrome uses.
  html = html.replace('</style>', '.screen{bottom:auto!important;right:auto!important;height:844px!important;width:390px!important}\n</style>');
  return html.replace(/<\/script>\s*<\/body>/, `\n${js}\n</script>\n</body>`);
}

function chrome(args: string[]): string {
  const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--window-size=390,844',
    '--force-device-scale-factor=2', '--virtual-time-budget=800', `--user-data-dir=${resolve(OUT, 'chrome-profile')}`, ...args],
    { maxBuffer: 1 << 26 });
  return r.stdout.toString();
}

function phoneKey(st: PhoneState): string {
  return createHash('sha1').update('v3' + JSON.stringify({ ...st, finger: 0 }) + readFileSync('phone/controller.html', 'utf8')).digest('hex').slice(0, 16);
}

function preparePhones(states: PhoneState[]): void {
  const page = resolve(OUT, 'phone/page.html');
  if (!phoneLayout) {
    writeFileSync(page, phonePage(null));
    const dom = chrome(['--dump-dom', `file://${page}`]);
    phoneLayout = JSON.parse(/<pre id="layout">(.*?)<\/pre>/s.exec(dom)![1].replace(/&quot;/g, '"'));
  }
  for (const st of states) {
    const key = phoneKey(st);
    if (phoneImages.has(key)) continue;
    const png = resolve(OUT, `phone/${key}.png`);
    if (!existsSync(png)) {
      writeFileSync(page, phonePage(st));
      chrome([`--screenshot=${png}`, `file://${page}`]);
    }
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', png, '-vf', `scale=${PHONE_W}:${PHONE_H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
      { maxBuffer: 1 << 26 }).stdout;
    phoneImages.set(key, new Uint32Array(raw.buffer, raw.byteOffset, raw.length / 4));
  }
}

function drawPhone(st: PhoneState, f: number): void {
  const img = phoneImages.get(phoneKey(st))!;
  const slide = Math.round((1 - ease(f / 18)) * (PHONE_W + 140));
  const x0 = OW - PHONE_W - 110 + slide, y0 = Math.round((OH - PHONE_H) / 2);
  // Body of the phone with rounded corners.
  const pad = 18, bx = x0 - pad, by = y0 - pad, bw = PHONE_W + pad * 2, bh = PHONE_H + pad * 2, r = 46;
  for (let y = 0; y < bh; y++) {
    const dy = y < r ? r - y : y >= bh - r ? y - (bh - r - 1) : 0;
    const inset = dy ? r - Math.round(Math.sqrt(r * r - dy * dy)) : 0;
    out.fillRect(bx + inset, by + y, bw - inset * 2, 1, y < 3 || y >= bh - 3 ? rgb(70, 66, 80) : rgb(22, 20, 28));
  }
  for (let y = 0; y < PHONE_H; y++) {
    const o = (y0 + y) * OW + x0;
    if (x0 >= OW) break;
    const w = Math.min(PHONE_W, OW - x0);
    out.pixels.set(img.subarray(y * PHONE_W, y * PHONE_W + w), o);
  }
  // The finger: a soft dot over the cell or button being touched.
  const at = st.finger >= 0 ? phoneLayout!.cells[st.finger] : st.hit >= 0 ? phoneLayout!.skills[st.hit] : null;
  if (at) {
    const fx = x0 + Math.round((at[0] * PHONE_W) / 390), fy = y0 + Math.round((at[1] * PHONE_H) / 844);
    for (let dy = -30; dy <= 30; dy++) {
      for (let dx = -30; dx <= 30; dx++) {
        const d = dx * dx + dy * dy;
        if (d > 900) continue;
        const i = (fy + dy) * OW + fx + dx;
        const p = out.pixels[i], a = d > 700 ? 0.25 : 0.5;
        const ch = (sh: number) => Math.round(((p >>> sh) & 255) * (1 - a) + 255 * a);
        out.pixels[i] = (0xff000000 | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
      }
    }
  }
}

// ---- Timeline ----------------------------------------------------------------------------------

interface Segment {
  name: string;
  dur: number;
  vo?: string;
  voAt?: number;
  music?: 'game' | 'win' | 'lobby';
  start(): void;
  frame(f: number): SfxName[];
}

const vo = (id: string) => duration(`${OUT}/vo/${id}.mp3`);
const segs: Segment[] = [];
let phoneSlot = 0;
let resultsQR: QRMatrix | null = null;
let phoneSeg: { seg: Segment; states: PhoneState[]; done: () => void } = null!;

// 1. Opening: a slow pan across a round in full swing, with the title.
{
  let run: Run;
  segs.push({
    name: 'öppning', dur: vo('v1') + 1.2, vo: 'v1', voAt: 0.5, music: 'game',
    start() { run = new Run().to(START_DELAY + 60 * 28); },
    frame(f) {
      const s = run.step();
      renderer.drawWorld(run.w, NAMES, false);
      const t = f / (this.dur * FPS);
      blit(240 + 480 * t, 300, 2);
      if (f > 6) {
        drawLogo(out, OW / 2, 300, 24, { tick: f - 6 });
        if (f > 90) Font.drawCentered(out, 'ETT PARTYSPEL FÖR UPP TILL FYRA', OW / 2, 560, GOLD, 5, SHADOW);
      }
      return f % 3 === 0 ? s : [];
    },
  });
}

// 2. The lobby: scan the code, players join.
{
  let tick = 0, joined = 0;
  const q = qrcode(0, 'M');
  q.addData('http://192.168.1.20:47800/');
  q.make();
  const n = q.getModuleCount();
  const bits = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) bits[y * n + x] = q.isDark(y, x) ? 1 : 0;
  const qr: QRMatrix = { size: n, bits };
  segs.push({
    name: 'lobby', dur: vo('v2') + 1.4, vo: 'v2', voAt: 0.3, music: 'game',
    start() { tick = 0; joined = 0; },
    frame(f) {
      tick++;
      const sounds: SfxName[] = [];
      const want = Math.min(4, Math.floor((f - 20) / 38) + 1);
      if (f >= 20 && want > joined) { joined = want; sounds.push('join'); }
      const slots: (SlotInfo | null)[] = NAMES.map((name, i) => (i < joined ? { name, isHost: i === 0 } : null));
      renderer.drawLobby(slots, qr, 'http://192.168.1.20:47800/', null, tick, 'tv');
      blit(480, 270, 1);
      return sounds;
    },
  });
  // The results screen at the end shows the same code.
  resultsQR = qr;
}

// 3. Countdown.
{
  let run: Run;
  segs.push({
    name: 'nedräkning', dur: 2.9, music: 'game',
    start() { run = new Run().to(START_DELAY - 130); },
    frame() {
      const s = run.step();
      renderer.drawWorld(run.w, NAMES);
      blit(480, 270, 1);
      return s;
    },
  });
}

// 4. The phone: slide over the zombies, pick one, give it a skill.
{
  let run: Run;
  const states: PhoneState[] = [];
  // Finger script, in frames from the start of the segment: slide over 1..5 and let 5 climb out,
  // slide back to 3 and let it climb too, give 5 its shroud as it falls, and then 6.
  const script: { f: number; pick?: number; skill?: Skill }[] = [
    { f: 30, pick: 0 }, { f: 40, pick: 1 }, { f: 50, pick: 2 }, { f: 60, pick: 3 }, { f: 70, pick: 4 },
    { f: 110, skill: Skill.Klattra }, { f: 175, pick: 3 }, { f: 185, pick: 2 }, { f: 222, skill: Skill.Klattra },
    { f: 240, pick: 3 }, { f: 248, pick: 4 }, { f: 262, skill: Skill.Svepning }, { f: 330, pick: 5 }, { f: 360, skill: Skill.Klattra },
  ];
  const startTick = START_DELAY + 60 * 7;
  const seg: Segment = {
    name: 'mobilen', dur: vo('v4') + 1.4, vo: 'v4', voAt: 0.6, music: 'game',
    start() {
      run = new Run(SEED, [phoneSlot]);
      run.shown.add(phoneSlot);
      run.to(startTick);
    },
    frame(f) {
      let hit = -1, finger = -1;
      const p = run.w.players[phoneSlot]!;
      const s = run.step((w) => {
        for (const e of script) {
          if (e.f === f && e.pick !== undefined) w.pick(phoneSlot, e.pick);
          if (e.f === f && e.skill !== undefined) { p.inventory[e.skill] = Math.max(1, p.inventory[e.skill]); w.useOnPicked(phoneSlot, e.skill); }
        }
      });
      const last = [...script].reverse().find((e) => e.f <= f);
      if (last && f - last.f < 22) {
        if (last.skill !== undefined) hit = last.skill;
        else finger = last.pick!;
      }
      renderer.drawWorld(run.w, NAMES);
      const c = p.crypt;
      blit(c.x + 150, c.y + 90, 2);
      const st: PhoneState = {
        z: run.w.zombieCodes(phoneSlot), f: run.w.zombieFlags(phoneSlot), inv: p.inventory.slice(), picked: p.picked,
        saved: p.saved, time: Math.ceil(run.w.timeLeft / 60), hit, finger,
      };
      if (prepared) drawPhone(st, f);
      else states.push(st);
      return s;
    },
  };
  let prepared = false;
  phoneSeg = { seg, states, done: () => { prepared = true; } };
  segs.push(seg);
}

// 5. Skill montage: close-ups found by trying each skill on many zombies.
const montage: { skill: Skill; title: string; vo: string; watch: number }[] = [
  { skill: Skill.Grav, title: 'GRÄVARE', vo: 'v5', watch: 170 },
  { skill: Skill.Bro, title: 'ARMBRO', vo: 'v6', watch: 200 },
  { skill: Skill.Klattra, title: 'KLÄTTRARE', vo: 'v7', watch: 170 },
  { skill: Skill.Svepning, title: 'SVEPNING', vo: 'v8', watch: 200 },
  { skill: Skill.Hacka, title: 'HACKARE', vo: 'v9', watch: 170 },
  { skill: Skill.Bomb, title: 'STINKBOMB', vo: 'v10', watch: 190 },
];
for (const m of montage) {
  let run: Run, moment: Moment, camX = 0, camY = 0;
  const pre = 24;
  segs.push({
    name: m.title, dur: Math.max(vo(m.vo) + 0.8, m.skill === Skill.Bomb ? 4.0 : 2.7), vo: m.vo, voAt: 0.25, music: 'game',
    start() {
      moment = findMoment(m.skill, START_DELAY + 60 * 12, START_DELAY + 60 * 80, m.watch);
      run = new Run().to(moment.tick - pre);
      const z = byId(run.w, moment.id)!;
      camX = z.x; camY = z.y - 30;
      console.log(`  ${m.title}: runda-tid ${((moment.tick - START_DELAY) / 60).toFixed(1)} s, poäng ${moment.score.toFixed(0)}`);
    },
    frame(f) {
      const s = run.step((w) => {
        if (w.tick === moment.tick) { give(w, byId(w, moment.id)!, m.skill); run.focus = moment.id; }
      });
      const z = byId(run.w, moment.id);
      if (z && z.isAlive) {
        camX += (z.x - camX) * 0.08;
        camY += (z.y - 30 - camY) * 0.08;
      }
      renderer.drawWorld(run.w, NAMES);
      blit(camX, camY, 2);
      if (run.w.tick >= moment.tick) caption(m.title, z ? PlayerColors.main[z.owner] : WHITE, run.w.tick - moment.tick);
      return s;
    },
  });
}

// 6. The race to the factory: the whole level.
{
  let run: Run;
  segs.push({
    name: 'fabriken', dur: vo('v11') + 1.2, vo: 'v11', voAt: 0.3, music: 'game',
    start() {
      // Start where the most zombies get saved in the next few seconds.
      const probe = new Run();
      const saves: number[] = [];
      while (probe.w.tick < START_DELAY + 60 * 120 && !probe.w.finished) {
        probe.step();
        saves.push(probe.w.players.reduce((n, p) => n + p!.saved, 0));
      }
      const win = Math.round(this.dur * FPS);
      let bestAt = START_DELAY;
      for (let t = START_DELAY; t + win < saves.length; t += 30) if (saves[t + win] - saves[t] > saves[bestAt + win] - saves[bestAt]) bestAt = t;
      run = new Run().to(bestAt);
    },
    frame(f) {
      const s = run.step();
      renderer.drawWorld(run.w, NAMES);
      blit(480, 270, 1);
      if (f > 20) caption('RÄDDA FLEST!', GOLD, f - 20, 'FÖRST TILL HJÄRNFABRIKEN VINNER');
      return s;
    },
  });
}

// 7. Bye bye: one player gives up and the horde goes off.
{
  let run: Run, slot = 0, camX = 480, camY = 270, zoom = 1;
  segs.push({
    name: 'bye bye', dur: Math.max(vo('v12') + 1.4, 5.0), vo: 'v12', voAt: 0.2, music: 'game',
    start() {
      run = new Run().to(START_DELAY + 60 * 40);
      // The player with the most zombies still out says bye bye.
      const count = (s: number) => run.w.zombies.filter((z) => z.owner === s && z.isActive).length;
      slot = [0, 1, 2, 3].sort((a, b) => count(b) - count(a))[0];
      // Zoom in on the biggest bunch of that player's zombies.
      const mine = run.w.zombies.filter((z) => z.owner === slot && z.isActive);
      let best = 0;
      for (const c of mine) {
        const near = mine.filter((z) => Math.abs(z.x - c.x) < 200 && Math.abs(z.y - c.y) < 100);
        if (near.length > best) {
          best = near.length;
          camX = near.reduce((n, z) => n + z.x, 0) / near.length;
          camY = near.reduce((n, z) => n + z.y, 0) / near.length - 20;
        }
      }
      zoom = 2;
    },
    frame(f) {
      const s = run.step((w) => { if (f === 40) w.quit(slot); });
      renderer.drawWorld(run.w, NAMES);
      blit(camX, camY, zoom);
      if (f >= 40) caption('BYE BYE!', PlayerColors.main[slot], f - 40, `${NAMES[slot]} GAV UPP`);
      return s;
    },
  });
}

// 8. Results.
{
  let run: Run, tick = 0;
  segs.push({
    name: 'resultat', dur: 3.6, music: 'win',
    start() {
      run = new Run();
      while (!run.w.finished) run.step();
      tick = 0;
    },
    frame(f) {
      tick++;
      renderer.drawResults(run.w, NAMES, tick, resultsQR);
      blit(480, 270, 1);
      return f === 0 ? ['win'] : [];
    },
  });
}

// 9. End card.
{
  let run: Run;
  segs.push({
    name: 'slut', dur: vo('v13') + 2.2, vo: 'v13', voAt: 0.4, music: 'lobby',
    start() { run = new Run().to(START_DELAY + 60 * 50); },
    frame(f) {
      run.step();
      renderer.drawWorld(run.w, NAMES, false);
      blit(480, 270, 1);
      out.shadeRect(0, 0, OW, OH);
      drawLogo(out, OW / 2, 220, 24, { tick: f + 30, sway: f });
      if (f > 30) Font.drawCentered(out, 'UPP TILL FYRA SPELARE', OW / 2, 520, GOLD, 6, SHADOW);
      if (f > 45) Font.drawCentered(out, 'MOBILEN ÄR HANDKONTROLLEN', OW / 2, 600, WHITE, 6, SHADOW);
      if (f > 70) Font.drawCentered(out, 'WEBB  -  APPLE TV', OW / 2, 760, rgb(140, 200, 255), 7, SHADOW);
      return [];
    },
  });
}
// ---- Render ------------------------------------------------------------------------------------

async function main(): Promise<void> {
  // The phone player is the one whose crypt is furthest to the left, so the phone covers no action.
  const first = new Run().w;
  phoneSlot = [0, 1, 2, 3].sort((a, b) => first.players[a]!.crypt.x - first.players[b]!.crypt.x)[0];

  // Dry run of the phone segment to know which phone screens are needed.
  console.log('Mobilbilder …');
  phoneSeg.seg.start();
  for (let f = 0; f < Math.round(phoneSeg.seg.dur * FPS); f++) phoneSeg.seg.frame(f);
  preparePhones(phoneSeg.states);
  phoneSeg.done();
  console.log(`  ${phoneImages.size} skärmar`);

  const totalFrames = segs.reduce((n, s) => n + Math.round(s.dur * FPS), 0);
  console.log(`Renderar ${(totalFrames / FPS).toFixed(1)} s (${totalFrames} bilder) …`);
  const enc = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${OW}x${OH}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-tune', 'animation', '-pix_fmt', 'yuv420p', `${OUT}/video-only.mp4`],
    { stdio: ['pipe', 'inherit', 'inherit'] });
  const sounds: { t: number; name: string }[] = [];
  const cues: { t: number; seg: Segment }[] = [];
  let t0 = 0;
  for (const seg of segs) {
    seg.start();
    cues.push({ t: t0, seg });
    const n = Math.round(seg.dur * FPS);
    for (let f = 0; f < n; f++) {
      for (const name of seg.frame(f)) sounds.push({ t: t0 + f / FPS, name });
      const buf = Buffer.from(out.bytes.buffer, out.bytes.byteOffset, out.bytes.length);
      if (!enc.stdin.write(buf)) await new Promise((r) => enc.stdin.once('drain', r));
    }
    console.log(`  ${seg.name.padEnd(11)} ${t0.toFixed(1)}–${(t0 + n / FPS).toFixed(1)} s`);
    t0 += n / FPS;
  }
  enc.stdin.end();
  await new Promise((r) => enc.on('close', r));

  console.log('Mixar ljud …');
  writeFileSync(`${OUT}/audio.f32`, mix(t0, sounds, cues));
  const final = `${OUT}/zombiings.mp4`;
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', `${OUT}/video-only.mp4`, '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', `${OUT}/audio.f32`,
    '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', String(RATE), '-movflags', '+faststart', '-shortest', final],
    { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg misslyckades');
  console.log(`Klar: ${final} (${t0.toFixed(1)} s)`);
}

// ---- Audio -------------------------------------------------------------------------------------

function decode(file: string, filter?: string): Float32Array {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, ...(filter ? ['-af', filter] : []), '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-'], { maxBuffer: 1 << 30 });
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

function mix(total: number, sounds: { t: number; name: string }[], cues: { t: number; seg: Segment }[]): Buffer {
  const n = Math.ceil(total * RATE) + RATE;
  const bus = new Float32Array(n * 2);
  const add = (src: Float32Array, at: number, gain: number | ((i: number) => number), from = 0, len = src.length / 2 - from) => {
    const s0 = Math.round(at * RATE);
    for (let i = 0; i < len; i++) {
      const o = s0 + i;
      if (o < 0 || o >= n) continue;
      const g = typeof gain === 'number' ? gain : gain(o);
      bus[o * 2] += src[(from + i) * 2] * g;
      bus[o * 2 + 1] += src[(from + i) * 2 + 1] * g;
    }
  };

  // Speaker, and where it talks (for ducking the music).
  const talking = new Uint8Array(n);
  for (const c of cues) {
    if (!c.seg.vo) continue;
    // Every line at the same, clear level: the speaker sits on top of the mix.
    const v = decode(`${OUT}/vo/${c.seg.vo}.mp3`, 'loudnorm=I=-15:TP=-1.5:LRA=7'), at = c.t + (c.seg.voAt ?? 0);
    add(v, at, 1.0);
    const a = Math.round(at * RATE);
    talking.fill(1, Math.max(0, a - RATE / 5), Math.min(n, a + v.length / 2 + RATE / 4));
  }
  // Smooth ducking envelope: music and game sounds drop to under a third while the speaker talks.
  const duck = new Float32Array(n);
  let d = 1;
  for (let i = 0; i < n; i++) { d += ((talking[i] ? 0.3 : 1) - d) * 0.0005; duck[i] = d; }

  // Music: the game track under everything up to the results, the jingle, then the lobby track.
  const music: Record<string, Float32Array> = { game: decode('assets/audio/music/game.mp3'), lobby: decode('assets/audio/music/lobby.mp3'), win: decode('assets/audio/sfx/win.mp3') };
  let i = 0;
  while (i < cues.length) {
    const kind = cues[i].seg.music;
    let j = i;
    while (j + 1 < cues.length && cues[j + 1].seg.music === kind) j++;
    const start = cues[i].t, end = j + 1 < cues.length ? cues[j + 1].t : total;
    if (kind && kind !== 'win') {
      const src = music[kind], len = Math.min(src.length / 2, Math.round((end - start + 0.4) * RATE));
      const fade = RATE * 0.4, s0 = Math.round(start * RATE);
      add(src, start, (o) => {
        const k = o - s0;
        const env = Math.min(1, k / (RATE * 0.05), (len - k) / fade);
        return 0.3 * Math.max(0, env) * duck[o];
      }, 0, len);
    }
    i = j + 1;
  }

  // Game sounds, thinned out like the web player does (no repeats closer than 70 ms, at most 3 at once).
  const cache = new Map<string, Float32Array>();
  const last = new Map<string, number>(), playing = new Map<string, number[]>();
  for (const s of sounds) {
    const file = s.name === 'win' ? 'assets/audio/sfx/win.mp3' : `assets/audio/sfx/${s.name}.mp3`;
    if (!existsSync(file)) continue;
    const busy = s.name === 'crunch' || s.name === 'brick' || s.name === 'tick' || s.name === 'groan';
    if (s.t - (last.get(s.name) ?? -9) < (busy ? 0.45 : 0.12)) continue;
    const ends = (playing.get(s.name) ?? []).filter((e) => e > s.t);
    if (ends.length >= 2) continue;
    let src = cache.get(file);
    if (!src) { src = decode(file); cache.set(file, src); }
    last.set(s.name, s.t);
    ends.push(s.t + src.length / 2 / RATE);
    playing.set(s.name, ends);
    add(src, s.t, s.name === 'win' ? 0.7 : (o) => (busy ? 0.1 : 0.2) * duck[o]);
  }
  // Soft clip.
  for (let k = 0; k < bus.length; k++) bus[k] = Math.tanh(bus[k]);
  return Buffer.from(bus.buffer);
}

main().catch((e) => { console.error(e); process.exit(1); });
