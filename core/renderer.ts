// Draws every screen of the game into the framebuffer.
import {
  brainPalette, Font, Framebuffer, mapPalette, mix, PlayerColors, rgb, scaled, Sprites, zombiePalette,
  type Palette, type Pixel, type SpriteArt,
} from './gfx';
import { makeBackground, type GridPoint } from './level';
import { drawLogo } from './logo';
import { GameWorld, SLUDGE_LINE, START_DELAY, type Zombie } from './world';

export interface SlotInfo {
  name: string;
  isHost: boolean;
}

export interface QRMatrix {
  size: number;
  bits: Uint8Array; // 1 = dark module, row by row
}

export type Platform = 'web' | 'tv';

const WHITE = rgb(255, 255, 255);
const BLACK = rgb(0, 0, 0);
const SHADOW = rgb(16, 8, 24);
const GREEN = rgb(132, 214, 92);
const HUD_TOP = 16;

export class Renderer {
  private readonly palettes: Palette[] = PlayerColors.main.map(zombiePalette);
  private readonly greyPalette = mapPalette(zombiePalette(rgb(80, 74, 90)), (c) => mix(c, rgb(40, 34, 50), 0.6));
  private lobbyBackground: Uint32Array | null = null;

  constructor(readonly fb: Framebuffer) {}

  // ---- Splash --------------------------------------------------------------------------------

  /** The first seconds after launch: the logo drops in letter by letter and starts to drip. */
  drawSplash(tick: number): void {
    const fb = this.fb, W = fb.width, H = fb.height;
    fb.pixels.set(this.lobbyBg());
    if (tick >= 0) drawLogo(fb, W / 2, 170, 11, { tick });
    if (tick > 90) {
      const c = tick < 110 ? mix(rgb(40, 28, 38), rgb(255, 236, 140), (tick - 90) / 20) : rgb(255, 236, 140);
      Font.drawCentered(fb, 'ETT PARTYSPEL FÖR UPP TILL FYRA', W / 2, 330, c, 3, SHADOW);
    }
    if (tick >= 0) this.drawParade(tick, 6);
  }

  private lobbyBg(): Uint32Array {
    if (!this.lobbyBackground) {
      const fb = this.fb, W = fb.width, H = fb.height;
      const bg = makeBackground(W, H, 4242, 840);
      for (let y = H - 16; y < H; y++) bg.fill(y < H - 14 ? rgb(70, 52, 60) : rgb(40, 28, 38), y * W, (y + 1) * W);
      this.lobbyBackground = bg;
    }
    return this.lobbyBackground;
  }

  private drawParade(tick: number, count: number): void {
    const fb = this.fb, W = fb.width, H = fb.height;
    const span = W + 80;
    for (let k = 0; k < count; k++) {
      const x = ((tick + ((k * span) / count) | 0) % span) - 40;
      const art = (((tick / 8) | 0) + k) % 2 === 0 ? Sprites.walkA : Sprites.walkB;
      fb.draw(art, x - 6, H - 36, this.palettes[k % 4]);
    }
  }

  // ---- Lobby ---------------------------------------------------------------------------------

  drawLobby(
    slots: (SlotInfo | null)[], qr: QRMatrix | null, url: string, error: string | null, tick: number, platform: Platform,
    audioLocked = false,
  ): void {
    const fb = this.fb, W = fb.width;
    fb.pixels.set(this.lobbyBg());

    drawLogo(fb, W / 2, 18, 5, { sway: tick });
    Font.drawCentered(fb, 'SKANNA KODEN MED MOBILEN FÖR ATT VARA MED', W / 2, 92, rgb(226, 214, 190), 2);

    const qrLeft = 80, qrTop = 128;
    if (qr) {
      const box = this.drawQR(qr, qrLeft, qrTop, 264);
      const shortURL = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
      Font.drawCentered(fb, shortURL, qrLeft + ((box / 2) | 0), qrTop + box + 16, rgb(200, 190, 170), 2);
    } else {
      Font.draw(fb, 'HITTAR INGET', qrLeft, qrTop + 80, rgb(255, 90, 80), 2);
      Font.draw(fb, 'NÄTVERK...', qrLeft, qrTop + 104, rgb(255, 90, 80), 2);
    }

    const sx = 460;
    for (let i = 0; i < 4; i++) {
      const y = 132 + i * 72;
      const s = slots[i];
      if (s) {
        const art = (((tick / 10) | 0) + i) % 2 === 0 ? Sprites.walkA : Sprites.walkB;
        fb.draw(art, sx, y, this.palettes[i], false, 3);
        Font.draw(fb, s.name, sx + 52, y + 8, PlayerColors.main[i], 4, SHADOW);
        Font.draw(fb, PlayerColors.names[i] + (s.isHost ? ' - VÄRD' : ''), sx + 52, y + 42, rgb(170, 160, 150), 2);
      } else {
        fb.draw(Sprites.walkB, sx, y, this.greyPalette, false, 3);
        Font.draw(fb, 'VÄNTAR...', sx + 52, y + 16, rgb(110, 100, 120), 4);
      }
    }

    const blink = ((tick / 30) | 0) % 2 === 0 ? rgb(255, 236, 140) : rgb(200, 180, 100);
    const anyone = slots.some((s) => s);
    Font.drawCentered(fb, anyone ? 'VÄRDEN TRYCKER STARTA PÅ MOBILEN' : 'VÄNTAR PÅ SPELARE...', W / 2, 432, blink, 2);
    const sub = platform === 'tv' ? 'ELLER TRYCK PÅ FJÄRRKONTROLLEN' : 'ELLER TRYCK ENTER   F = HELSKÄRM';
    Font.drawCentered(fb, sub, W / 2, 456, rgb(150, 140, 160), 2);
    if (audioLocked && ((tick / 40) | 0) % 2 === 0) Font.drawCentered(fb, 'TRYCK PÅ EN TANGENT FÖR LJUD', W / 2, 484, rgb(140, 200, 255), 2);
    if (error) Font.drawCentered(fb, 'NÄTVERKSFEL: ' + error.toUpperCase().slice(0, 60), W / 2, 404, rgb(255, 90, 80), 2);

    this.drawParade(tick, 6);
  }

  // ---- Game ----------------------------------------------------------------------------------

  drawWorld(w: GameWorld, names: (string | null)[], overlays = true): void {
    const fb = this.fb, W = fb.width;
    fb.pixels.set(w.terrain.composite);
    this.drawSludge(w.tick);
    this.drawExit(w.layout.exit, w.tick);
    w.players.forEach((p, i) => p && this.drawCrypt(p.crypt, i));
    for (const b of w.brains) {
      const bob = (((w.tick + b.phase) / 15) | 0) % 2;
      fb.draw(Sprites.brain, b.x - 7, b.y - 4 - bob * 2, brainPalette);
    }
    for (const z of w.zombies) if (z.isAlive) this.drawZombie(z);
    for (const p of w.particles) fb.set(Math.floor(p.x), Math.floor(p.y), p.color);
    for (const t of w.texts) {
      // Kept inside the screen, so text over the outer crypts is not cut off.
      const half = (Font.width(t.text, t.size ?? 2) >> 1) + 4;
      const x = Math.min(W - half, Math.max(half, Math.floor(t.x)));
      Font.drawCentered(fb, t.text, x, Math.floor(t.y), t.color, t.size ?? 2, SHADOW);
    }
    if (!overlays) return;

    w.players.forEach((p, i) => {
      if (!p || p.quit) return;
      const color = PlayerColors.main[i];
      if (p.usesCursor) {
        const z = w.target(i, p.selected);
        if (z && ((w.tick / 6) | 0) % 4 !== 0) this.drawBrackets(z.x - 10, z.y - 24, z.x + 9, z.y + 2, color);
        this.drawCursor(Math.round(p.cursorX), Math.round(p.cursorY), color);
        return;
      }
      // Picked on the phone: corner marks and the zombie's number. A new pick pulses for a second.
      const z = w.zombies.find((z) => z.owner === i && z.num === p.picked);
      if (!z || !z.isActive) return;
      const since = w.tick - p.pickTick;
      const grow = since < 60 ? Math.round(6 * Math.abs(Math.sin(since / 6))) : 0;
      this.drawBrackets(z.x - 12 - grow, z.y - 26 - grow, z.x + 11 + grow, z.y + 4 + grow, color);
      Font.drawCentered(fb, String(z.num + 1), z.x, z.y - 44 - grow, since < 60 && ((since / 5) | 0) % 2 ? WHITE : color, 2, SHADOW);
    });

    this.drawHUD(w, names);

    const t = w.tick;
    if (t < START_DELAY) Font.drawCentered(fb, String(3 - ((t / 60) | 0)), W / 2, 200, rgb(255, 236, 140), 16, SHADOW);
    else if (t < START_DELAY + 50) Font.drawCentered(fb, 'KÖR!', W / 2, 208, GREEN, 12, SHADOW);
    if (t < START_DELAY + 150) {
      w.players.forEach((p, i) => {
        if (p) Font.drawCentered(fb, names[i] ?? PlayerColors.names[i], p.crypt.x, p.crypt.y - 72, PlayerColors.main[i], 2, SHADOW);
      });
    }
  }

  /** Draws a QR code with a white quiet zone and a green frame, at most `max` pixels wide; returns its size. */
  private drawQR(qr: QRMatrix, left: number, top: number, max: number): number {
    const fb = this.fb, quiet = 2;
    const scale = Math.max(2, Math.min(8, Math.floor(max / (qr.size + quiet * 2))));
    const box = (qr.size + quiet * 2) * scale;
    fb.fillRect(left - 4, top - 4, box + 8, box + 8, GREEN);
    fb.fillRect(left, top, box, box, WHITE);
    for (let my = 0; my < qr.size; my++) {
      for (let mx = 0; mx < qr.size; mx++) {
        if (qr.bits[my * qr.size + mx]) fb.fillRect(left + (mx + quiet) * scale, top + (my + quiet) * scale, scale, scale, BLACK);
      }
    }
    return box;
  }

  drawResults(w: GameWorld, names: (string | null)[], tick: number, qr: QRMatrix | null = null): void {
    const fb = this.fb, W = fb.width;
    this.drawWorld(w, names, false);
    fb.shadeRect(0, 0, fb.width, fb.height, 0.3);
    Font.drawCentered(fb, 'RESULTAT', W / 2, 40, GREEN, 6, SHADOW);

    const order = w.ranking();
    if (order.length) {
      const best = w.players[order[0]]!;
      const second = order.length > 1 ? w.players[order[1]]! : null;
      const tie = !!second && second.saved === best.saved && second.dead === best.dead;
      const text = tie ? 'OAVGJORT!' : `VINNARE: ${names[order[0]] ?? PlayerColors.names[order[0]]}!`;
      if (((tick / 20) | 0) % 3 !== 0) Font.drawCentered(fb, text, W / 2, 108, tie ? WHITE : PlayerColors.main[order[0]], 4, SHADOW);
    }
    order.forEach((slot, rank) => {
      const p = w.players[slot]!;
      const y = 168 + rank * 64;
      Font.draw(fb, `${rank + 1}.`, 192, y + 12, WHITE, 4);
      const art = rank === 0 && ((tick / 10) | 0) % 2 === 0 ? Sprites.fall : Sprites.walkA;
      fb.draw(art, 252, y - 2, this.palettes[slot], false, 3);
      Font.draw(fb, names[slot] ?? PlayerColors.names[slot], 304, y + 12, PlayerColors.main[slot], 4, SHADOW);
      Font.draw(fb, `RÄDDADE ${p.saved}`, 600, y + 8, WHITE, 2);
      Font.draw(fb, `DÖDA ${p.dead}`, 600, y + 30, rgb(170, 160, 150), 2);
    });
    const blink = ((tick / 30) | 0) % 2 === 0 ? rgb(255, 236, 140) : rgb(200, 180, 100);
    Font.drawCentered(fb, 'VÄRDEN TRYCKER NY RUNDA PÅ MOBILEN', W / 2, 472, blink, 2);
    if (qr) {
      // New players can scan in between rounds and join the next one.
      const box = (qr.size + 4) * Math.max(2, Math.min(8, Math.floor(110 / (qr.size + 4))));
      const left = W - 32 - box, top = fb.height - 40 - box;
      this.drawQR(qr, left, top, 110);
      Font.drawCentered(fb, 'NY SPELARE?', left + (box >> 1), top - 34, rgb(226, 214, 190), 2, SHADOW);
      Font.drawCentered(fb, 'SKANNA HÄR', left + (box >> 1), top - 16, rgb(170, 160, 150), 1);
    }
  }

  // ---- Pieces --------------------------------------------------------------------------------

  private drawZombie(z: Zombie): void {
    const fb = this.fb;
    let art: SpriteArt;
    switch (z.state) {
      case 'walking':
      case 'exiting': art = ((z.anim / 12) | 0) % 2 === 0 ? Sprites.walkA : Sprites.walkB; break;
      case 'falling': art = Sprites.fall; break;
      case 'digging': art = ((z.tick / 8) | 0) % 2 === 0 ? Sprites.digA : Sprites.digB; break;
      case 'bashing': art = ((z.tick / 10) | 0) % 2 === 0 ? Sprites.bashA : Sprites.walkA; break;
      case 'building': art = Sprites.build; break;
      case 'climbing': art = ((z.tick / 8) | 0) % 2 === 0 ? Sprites.climbA : Sprites.climbB; break;
      case 'mining': art = ((z.tick / 9) | 0) % 2 === 0 ? Sprites.mineA : Sprites.mineB; break;
      case 'blocking': art = Sprites.block; break;
      case 'splatting':
        fb.draw(Sprites.splat, z.x - 9, z.y - 5, this.palettes[z.owner]);
        return;
      default:
        return;
    }
    let pal = this.palettes[z.owner];
    if (z.state === 'exiting') {
      const f = Math.max(0, 1 - z.tick / 24);
      pal = mapPalette(pal, (c) => scaled(c, f));
    }
    if (z.bombTimer > 0 && z.bombTimer < 60 && ((z.bombTimer / 4) | 0) % 2 === 0) pal = mapPalette(pal, () => WHITE);
    if (z.state === 'falling' && z.floater && z.fall >= 24) this.drawShroud(z.x, z.y, z.anim);
    fb.draw(art, z.x - 6, z.y - 19, pal, z.dir < 0 && z.state !== 'blocking');
    // Small marks for lasting abilities: a hand for climbers, a cloth for floaters.
    if (z.climber && z.state !== 'climbing') fb.fillRect(z.x - 7, z.y - 21, 2, 2, rgb(255, 214, 120));
    if (z.floater && z.state !== 'falling') fb.fillRect(z.x + 5, z.y - 21, 2, 2, rgb(230, 230, 240));
    if (z.bombTimer > 0) Font.drawCentered(fb, String((((z.bombTimer - 1) / 50) | 0) + 1), z.x, z.y - 38, rgb(255, 240, 120), 2, BLACK);
  }

  /** The burial shroud a floater hangs from, billowing a little. (x, y) is the zombie's feet. */
  private drawShroud(x: number, y: number, anim: number): void {
    const fb = this.fb;
    const cloth = rgb(226, 222, 214), shade = rgb(170, 164, 160), line = rgb(120, 116, 110);
    const sway = ((anim / 10) | 0) % 2;
    const top = y - 31;
    const rows = [[-5, 10], [-8, 16], [-10, 20], [-11, 22], [-11, 22]];
    rows.forEach(([dx, w], r) => fb.fillRect(x + dx + sway, top + r, w + 1, 1, r === 4 ? shade : cloth));
    for (let k = 0; k < 4; k++) fb.fillRect(x - 11 + sway + k * 7, top + 5, 2, 1, shade); // ragged hem
    // Cords from the hem down to the raised hands.
    for (let k = 0; k <= 10; k++) {
      fb.set(x - 10 + sway + Math.round((k * (4 - sway)) / 10), top + 5 + k, line);
      fb.set(x + 11 + sway - Math.round((k * (6 + sway)) / 10), top + 5 + k, line);
    }
  }

  private drawSludge(tick: number): void {
    const fb = this.fb, W = fb.width, H = fb.height;
    const crest = rgb(140, 235, 90), body = rgb(54, 140, 44), deep = rgb(36, 104, 34);
    fb.fillRect(0, SLUDGE_LINE + 7, W, H - SLUDGE_LINE - 7, body);
    for (let x = 0; x < W; x++) {
      const wy = SLUDGE_LINE + Math.floor(3 + 3 * Math.sin(x / 14 + tick / 15));
      fb.set(x, wy, crest);
      fb.fillRect(x, wy + 1, 1, SLUDGE_LINE + 7 - wy - 1, body);
    }
    fb.fillRect(0, H - 4, W, 4, deep);
    for (let k = 0; k < 8; k++) {
      const phase = (tick + k * 37) % 90;
      if (phase < 40) {
        const bx = (k * 127 + ((tick / 90) | 0) * 53) % W;
        const by = H - 4 - ((phase / 5) | 0);
        fb.fillRect(bx, by, 2, 2, rgb(170, 245, 120));
      }
    }
  }

  private drawExit(e: GridPoint, tick: number): void {
    const fb = this.fb;
    const wall = rgb(62, 74, 66), wallDark = rgb(44, 52, 48), wallLight = rgb(80, 94, 84);
    // Planked walls.
    fb.fillRect(e.x - 36, e.y - 36, 74, 37, wall);
    for (let yy = e.y - 31; yy <= e.y; yy += 6) fb.fillRect(e.x - 36, yy, 74, 1, wallDark);
    for (let yy = e.y - 36; yy <= e.y; yy += 6) fb.fillRect(e.x - 36, yy, 74, 1, wallLight);
    // Roof with an overhang and a chimney.
    fb.fillRect(e.x - 42, e.y - 44, 86, 8, rgb(90, 40, 60));
    fb.fillRect(e.x - 42, e.y - 44, 86, 2, rgb(120, 56, 80));
    fb.fillRect(e.x - 42, e.y - 37, 86, 1, rgb(56, 24, 38));
    fb.fillRect(e.x + 18, e.y - 60, 10, 16, wallDark);
    fb.fillRect(e.x + 17, e.y - 62, 12, 3, rgb(34, 40, 36));
    for (let k = 0; k < 3; k++) {
      const ph = (((tick / 2) | 0) + k * 20) % 60;
      const sy = e.y - 64 - ((ph / 1.5) | 0);
      const sx = e.x + 22 + Math.trunc(4 * Math.sin(ph / 6));
      const r = 2 + ((ph / 20) | 0);
      fb.fillRect(sx - r, sy - r, r * 2 + 1, r * 2 + 1, mix(rgb(120, 110, 130), rgb(40, 30, 60), ph / 60));
    }
    // Glowing door and windows.
    const glow = 0.5 + 0.5 * Math.sin(tick / 10);
    fb.fillRect(e.x - 10, e.y - 22, 22, 23, rgb(20, 8, 16));
    fb.fillRect(e.x - 8, e.y - 20, 18, 21, mix(rgb(120, 30, 70), rgb(230, 90, 140), glow * 0.5));
    fb.fillRect(e.x + 5, e.y - 10, 2, 2, rgb(250, 210, 120));
    for (const wx of [e.x - 30, e.x + 22]) {
      fb.fillRect(wx - 1, e.y - 29, 12, 10, rgb(30, 26, 24));
      fb.fillRect(wx, e.y - 28, 10, 8, rgb(220, 230, 120));
      fb.fillRect(wx + 4, e.y - 28, 2, 8, rgb(30, 26, 24));
      fb.fillRect(wx, e.y - 25, 10, 1, rgb(30, 26, 24));
    }
    const bob = ((tick / 20) | 0) % 2;
    fb.draw(Sprites.brain, e.x - 14, e.y - 62 - bob * 2, brainPalette, false, 2);
  }

  private drawCrypt(c: GridPoint, slot: number): void {
    const fb = this.fb;
    const stone = rgb(100, 98, 114), dark = rgb(62, 60, 74), light = rgb(130, 128, 146), col = PlayerColors.main[slot];
    // Stone house with block lines.
    fb.fillRect(c.x - 18, c.y - 24, 38, 25, dark);
    fb.fillRect(c.x - 16, c.y - 22, 34, 23, stone);
    for (let yy = c.y - 16; yy < c.y; yy += 6) fb.fillRect(c.x - 16, yy, 34, 1, dark);
    // Roof in the player's colour, stepped.
    for (let i = 0; i < 12; i++) {
      const shade = i === 0 ? scaled(col, 0.55) : i < 3 ? scaled(col, 0.8) : col;
      fb.fillRect(c.x - 22 + i, c.y - 26 - i, 46 - 2 * i, 1, shade);
    }
    fb.fillRect(c.x - 10, c.y - 37, 22, 1, scaled(col, 1.15));
    // Cross on top.
    fb.fillRect(c.x, c.y - 48, 2, 12, light);
    fb.fillRect(c.x - 4, c.y - 44, 10, 2, light);
    // Door and pillars.
    fb.fillRect(c.x - 6, c.y - 16, 14, 17, rgb(14, 8, 20));
    fb.fillRect(c.x - 7, c.y - 17, 16, 1, light);
    fb.fillRect(c.x - 14, c.y - 20, 2, 21, light);
    fb.fillRect(c.x + 14, c.y - 20, 2, 21, light);
  }

  private drawCursor(x: number, y: number, color: Pixel): void {
    const fb = this.fb;
    for (const [dx, dy, w, h] of [[-9, -1, 6, 3], [4, -1, 6, 3], [-1, -9, 3, 6], [-1, 4, 3, 6]]) fb.fillRect(x + dx - 1, y + dy - 1, w + 2, h + 2, BLACK);
    for (const [dx, dy, w, h] of [[-8, 0, 5, 1], [4, 0, 5, 1], [0, -8, 1, 5], [0, 4, 1, 5]]) fb.fillRect(x + dx, y + dy, w, h, color);
    fb.set(x, y, color);
  }

  private drawBrackets(x0: number, y0: number, x1: number, y1: number, color: Pixel): void {
    for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      const hx = sx > 0 ? cx : cx - 5, vy = sy > 0 ? cy : cy - 5;
      this.fb.fillRect(hx, sy > 0 ? cy : cy - 1, 6, 2, color);
      this.fb.fillRect(sx > 0 ? cx : cx - 1, vy, 2, 6, color);
    }
  }

  private drawHUD(w: GameWorld, names: (string | null)[]): void {
    const fb = this.fb;
    // Kept away from the screen edges, which some TVs cut off.
    const top = HUD_TOP, ty = top + 4;
    fb.shadeRect(24, top, fb.width - 48, 22, 0.35);
    const xs = [36, 224, 552, 740];
    w.players.forEach((p, i) => {
      if (!p) return;
      const c = p.quit ? rgb(110, 100, 120) : PlayerColors.main[i], x = xs[i];
      fb.fillRect(x, ty, 14, 14, BLACK);
      fb.fillRect(x + 2, ty + 2, 10, 10, c);
      Font.draw(fb, (names[i] ?? PlayerColors.names[i]).slice(0, 6), x + 20, ty, c, 2);
      Font.draw(fb, p.quit ? 'BYE' : String(p.saved).padStart(2, '0'), x + 104, ty, p.quit ? c : WHITE, 2);
    });
    const secs = Math.max(0, Math.floor((w.timeLeft + 59) / 60));
    Font.drawCentered(fb, `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, fb.width / 2, ty,
      secs <= 30 ? rgb(255, 90, 80) : rgb(230, 220, 200), 2);
  }
}
