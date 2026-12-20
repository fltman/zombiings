// The ZOMBIINGS logo: chunky pixel letters with an outline, a green gradient, slime dripping off the
// bottom edges and red eyes glowing inside the O. Used on the splash screen, in the lobby, for the
// Apple TV launch image and in the product video.
import { Font, type Framebuffer, mix, rgb, type Pixel } from './gfx';

const TEXT = 'ZOMBIINGS';
const OUTLINE = rgb(18, 10, 24);
const SHADOW = rgb(40, 16, 52);
const TOP = rgb(214, 255, 150), LIGHT = rgb(176, 236, 104), MID = rgb(126, 206, 84), DARK = rgb(70, 140, 58), EDGE = rgb(46, 98, 44);
const EYE = rgb(255, 64, 48), EYE_GLOW = rgb(255, 170, 120);

/** Letter outlines as 5x7 bit rows, taken from the game font. */
function glyph(ch: string): number[] {
  const rows: number[] = [];
  const probe = { width: 5, height: 9, pixels: new Uint32Array(45), set(x: number, y: number) { if (x >= 0 && x < 5 && y >= 0 && y < 9) this.pixels[y * 5 + x] = 1; }, fillRect() {} };
  Font.draw(probe as unknown as Framebuffer, ch, 0, 0, 1);
  for (let y = 0; y < 7; y++) {
    let bits = 0;
    for (let x = 0; x < 5; x++) if (probe.pixels[y * 5 + x]) bits |= 1 << (4 - x);
    rows.push((bits << 1) | bits); // bold: every pixel also fills the one to its right (6 wide)
  }
  return rows;
}
const GLYPHS = [...TEXT].map(glyph);

const hash = (n: number) => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  return (Math.imul(h, 0xc2b2ae35) ^ (h >>> 16)) >>> 0;
};

export interface LogoOptions {
  /** Frames since the logo appeared: letters drop in and the slime grows. Omit for the finished logo. */
  tick?: number;
  /** Letters sway gently (in the lobby). */
  sway?: number;
}

/** Width in pixels of the logo at block size `s`. */
export function logoWidth(s: number): number {
  return (TEXT.length * ADV - 1) * s;
}
const GW = 6, ADV = 7; // glyph width and advance, in letter pixels

/** Draws the logo centred on `cx` with its top at `y`; `s` is the size of one letter pixel. */
export function drawLogo(fb: Framebuffer, cx: number, y: number, s: number, opts: LogoOptions = {}): void {
  const tick = opts.tick ?? 1e6;
  const o = Math.max(1, Math.round(s / 3)); // outline thickness
  const left = Math.round(cx - logoWidth(s) / 2);

  // Where each letter is: a lurching baseline, the drop-in animation and the optional sway.
  const pos = GLYPHS.map((_, i) => {
    const lurch = Math.round(Math.sin(i * 1.9 + 0.6) * s * 0.55);
    const t = (tick - i * 6) / 26;
    const drop = t >= 1 ? 0 : t <= 0 ? -1 : -Math.pow(1 - t, 2) * Math.abs(Math.cos(t * 7));
    const sway = opts.sway ? Math.round(Math.sin(opts.sway / 20 + i * 0.8) * s * 0.3) : 0;
    return { x: left + i * ADV * s, y: y + lurch + sway + Math.round(drop * (y + 10 * s)), visible: t > 0 };
  });

  const each = (fn: (px: number, py: number, row: number, col: number, g: number[], i: number) => void) => {
    GLYPHS.forEach((g, i) => {
      if (!pos[i].visible) return;
      for (let row = 0; row < 7; row++) for (let col = 0; col < GW; col++) {
        if (g[row] & (1 << (GW - 1 - col))) fn(pos[i].x + col * s, pos[i].y + row * s, row, col, g, i);
      }
    });
  };
  const on = (g: number[], row: number, col: number) => row >= 0 && row < 7 && col >= 0 && col < GW && (g[row] & (1 << (GW - 1 - col))) !== 0;

  // Slime drips from the lowest pixel of some columns; they grow in after the letter has landed.
  const drips: { x: number; y: number; len: number; w: number; i: number }[] = [];
  GLYPHS.forEach((g, i) => {
    for (let col = 0; col < GW; col++) {
      let row = 6;
      while (row >= 0 && !on(g, row, col)) row--;
      if (row < 0) continue;
      const h = hash(i * 97 + col * 13 + row);
      if (h % 3 !== 0 || (col > 0 && on(g, row, col - 1) && hash(i * 97 + (col - 1) * 13 + row) % 3 === 0)) continue;
      const grow = Math.min(1, Math.max(0, (tick - i * 6 - 24) / 50));
      const full = s * (1 + (h >>> 4) % 3) + (h >>> 8) % Math.max(1, s);
      drips.push({ x: pos[i].x + col * s + Math.round(s * 0.2), y: pos[i].y + (row + 1) * s, len: Math.round(full * grow), w: Math.max(1, Math.round(s * 0.6)), i });
    }
  });

  // 1. Drop shadow, 2. outline (also around the drips), 3. fill.
  each((px, py) => fb.fillRect(px + o * 2, py + o * 2, s + o, s + o, SHADOW));
  each((px, py) => fb.fillRect(px - o, py - o, s + 2 * o, s + 2 * o, OUTLINE));
  for (const d of drips) if (d.len > 0) fb.fillRect(d.x - o, d.y - o, d.w + 2 * o, d.len + 2 * o, OUTLINE);
  for (const d of drips) {
    if (d.len <= 0) continue;
    fb.fillRect(d.x, d.y - o, d.w, d.len + o, DARK);
    fb.fillRect(d.x, d.y + d.len - Math.max(1, o), d.w, Math.max(1, o), MID); // round, shiny tip
    // Now and then a drop lets go and falls.
    const period = 90 + (hash(d.x) % 60), phase = (tick + hash(d.x * 7)) % period;
    if (d.len > s && phase < 30 && tick < 1e5) {
      const dy = d.y + d.len + o + Math.round((phase * phase) / 12);
      fb.fillRect(d.x, dy, d.w, d.w, MID);
    }
  }

  each((px, py, row, col, g) => {
    const base = row <= 1 ? LIGHT : row <= 4 ? MID : DARK;
    fb.fillRect(px, py, s, s, base);
    if (!on(g, row - 1, col)) fb.fillRect(px, py, s, o, TOP); // light top edge
    if (!on(g, row + 1, col)) fb.fillRect(px, py + s - o, s, o, EDGE); // dark bottom edge
    if (!on(g, row, col - 1) && s >= 4) fb.fillRect(px, py, o, s, mix(base, TOP, 0.5));
  });
  // Red eyes inside the O.
  const oi = TEXT.indexOf('O');
  if (pos[oi].visible) {
    const blink = Math.floor(tick / 6) % 40 === 0;
    // The bold O's hole is two letter pixels wide (columns 2–3): one eye in each half.
    const e = Math.max(1, Math.round(s * 0.7)), ey = pos[oi].y + 3 * s;
    const glow = 0.5 + 0.5 * Math.sin(tick / 8);
    for (const ex of [pos[oi].x + 2 * s + ((s - e) >> 1) - Math.round(s * 0.1), pos[oi].x + 3 * s + ((s - e) >> 1) + Math.round(s * 0.1)]) {
      if (blink) fb.fillRect(ex, ey + (e >> 1), e, Math.max(1, Math.round(s * 0.2)), EYE);
      else {
        fb.fillRect(ex, ey, e, e, mix(EYE, EYE_GLOW, glow * 0.6));
        fb.fillRect(ex + (e >> 2), ey + (e >> 2), Math.max(1, e >> 2), Math.max(1, e >> 2), rgb(255, 240, 200));
      }
    }
  }
}

/** The logo's colours, for things drawn next to it. */
export const LogoColors: { fill: Pixel; outline: Pixel } = { fill: MID, outline: OUTLINE };
