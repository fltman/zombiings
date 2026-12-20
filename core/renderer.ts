// Draws every screen of the game into the framebuffer.
import {
  brainPalette, Font, Framebuffer, mapPalette, mix, PlayerColors, rgb, scaled, Sprites, zombiePalette,
  type Palette, type Pixel, type SpriteArt,
} from './gfx';
import { makeBackground, type GridPoint } from './level';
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

export class Renderer {
  private readonly palettes: Palette[] = PlayerColors.main.map(zombiePalette);
  private readonly greyPalette = mapPalette(zombiePalette(rgb(80, 74, 90)), (c) => mix(c, rgb(40, 34, 50), 0.6));
  private lobbyBackground: Uint32Array | null = null;

  constructor(readonly fb: Framebuffer) {}

  // ---- Lobby ---------------------------------------------------------------------------------

  drawLobby(
    slots: (SlotInfo | null)[], qr: QRMatrix | null, url: string, error: string | null, tick: number, platform: Platform,
    audioLocked = false,
  ): void {
    const fb = this.fb, W = fb.width, H = fb.height;
    if (!this.lobbyBackground) {
      const bg = makeBackground(W, H, 4242, 420);
      for (let y = H - 8; y < H; y++) bg.fill(y === H - 8 ? rgb(70, 52, 60) : rgb(40, 28, 38), y * W, (y + 1) * W);
      this.lobbyBackground = bg;
    }
    fb.pixels.set(this.lobbyBackground);

    Font.drawCentered(fb, 'ZOMBIINGS', W / 2, 10, GREEN, 4, SHADOW);
    Font.drawCentered(fb, 'SKANNA KODEN MED MOBILEN FÖR ATT VARA MED', W / 2, 46, rgb(226, 214, 190));

    const qrLeft = 40, qrTop = 64;
    if (qr) {
      const quiet = 2;
      const scale = Math.max(2, Math.min(4, Math.floor(132 / (qr.size + quiet * 2))));
      const box = (qr.size + quiet * 2) * scale;
      fb.fillRect(qrLeft - 2, qrTop - 2, box + 4, box + 4, GREEN);
      fb.fillRect(qrLeft, qrTop, box, box, WHITE);
      for (let my = 0; my < qr.size; my++) {
        for (let mx = 0; mx < qr.size; mx++) {
          if (qr.bits[my * qr.size + mx]) fb.fillRect(qrLeft + (mx + quiet) * scale, qrTop + (my + quiet) * scale, scale, scale, BLACK);
        }
      }
      const shortURL = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
      Font.drawCentered(fb, shortURL, qrLeft + ((box / 2) | 0), qrTop + box + 8, rgb(200, 190, 170));
    } else {
      Font.draw(fb, 'HITTAR INGET', qrLeft, qrTop + 40, rgb(255, 90, 80));
      Font.draw(fb, 'NÄTVERK...', qrLeft, qrTop + 52, rgb(255, 90, 80));
    }

    const sx = 230;
    for (let i = 0; i < 4; i++) {
      const y = 66 + i * 36;
      const s = slots[i];
      if (s) {
        const art = (((tick / 10) | 0) + i) % 2 === 0 ? Sprites.walkA : Sprites.walkB;
        fb.draw(art, sx, y, this.palettes[i], false, 3);
        Font.draw(fb, s.name, sx + 26, y + 4, PlayerColors.main[i], 2, SHADOW);
        Font.draw(fb, PlayerColors.names[i] + (s.isHost ? ' - VÄRD' : ''), sx + 26, y + 21, rgb(170, 160, 150));
      } else {
        fb.draw(Sprites.walkB, sx, y, this.greyPalette, false, 3);
        Font.draw(fb, 'VÄNTAR...', sx + 26, y + 8, rgb(110, 100, 120), 2);
      }
    }

    const blink = ((tick / 30) | 0) % 2 === 0 ? rgb(255, 236, 140) : rgb(200, 180, 100);
    const anyone = slots.some((s) => s);
    Font.drawCentered(fb, anyone ? 'VÄRDEN TRYCKER STARTA PÅ MOBILEN' : 'VÄNTAR PÅ SPELARE...', W / 2, 216, blink);
    const sub = platform === 'tv' ? 'ELLER TRYCK PÅ FJÄRRKONTROLLEN' : 'ELLER TRYCK ENTER   F = HELSKÄRM';
    Font.drawCentered(fb, sub, W / 2, 228, rgb(150, 140, 160));
    if (audioLocked && ((tick / 40) | 0) % 2 === 0) Font.drawCentered(fb, 'TRYCK PÅ EN TANGENT FÖR LJUD', W / 2, 242, rgb(140, 200, 255));
    if (error) Font.drawCentered(fb, 'NÄTVERKSFEL: ' + error.toUpperCase().slice(0, 60), W / 2, 202, rgb(255, 90, 80));

    // A little parade along the bottom.
    const span = W + 40;
    for (let k = 0; k < 6; k++) {
      const x = ((((tick / 2) | 0) + ((k * span) / 6) | 0) % span) - 20;
      const art = (((tick / 8) | 0) + k) % 2 === 0 ? Sprites.walkA : Sprites.walkB;
      fb.draw(art, x - 3, H - 18, this.palettes[k % 4]);
    }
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
      fb.draw(Sprites.brain, b.x - 3, b.y - 2 - bob, brainPalette);
    }
    for (const z of w.zombies) if (z.isAlive) this.drawZombie(z);
    for (const p of w.particles) fb.set(Math.floor(p.x), Math.floor(p.y), p.color);
    for (const t of w.texts) Font.drawCentered(fb, t.text, Math.floor(t.x), Math.floor(t.y), t.color, 1, SHADOW);
    if (!overlays) return;

    w.players.forEach((p, i) => {
      if (!p) return;
      const color = PlayerColors.main[i];
      if (p.usesCursor) {
        const z = w.target(i, p.selected);
        if (z && ((w.tick / 6) | 0) % 4 !== 0) this.drawBrackets(z.x - 5, z.y - 12, z.x + 4, z.y + 1, color);
        this.drawCursor(Math.round(p.cursorX), Math.round(p.cursorY), color);
        return;
      }
      // Picked on the phone: corner marks and the zombie's number. A new pick pulses for a second.
      const z = w.zombies.find((z) => z.owner === i && z.num === p.picked);
      if (!z || !z.isActive) return;
      const since = w.tick - p.pickTick;
      const grow = since < 60 ? Math.round(3 * Math.abs(Math.sin(since / 6))) : 0;
      this.drawBrackets(z.x - 6 - grow, z.y - 13 - grow, z.x + 5 + grow, z.y + 2 + grow, color);
      Font.drawCentered(fb, String(z.num + 1), z.x, z.y - 22 - grow, since < 60 && ((since / 5) | 0) % 2 ? WHITE : color, 1, SHADOW);
    });

    this.drawHUD(w, names);

    const t = w.tick;
    if (t < START_DELAY) Font.drawCentered(fb, String(3 - ((t / 60) | 0)), W / 2, 100, rgb(255, 236, 140), 8, SHADOW);
    else if (t < START_DELAY + 50) Font.drawCentered(fb, 'KÖR!', W / 2, 104, GREEN, 6, SHADOW);
    if (t < START_DELAY + 150) {
      w.players.forEach((p, i) => {
        if (p) Font.drawCentered(fb, names[i] ?? PlayerColors.names[i], p.crypt.x, p.crypt.y - 36, PlayerColors.main[i], 1, SHADOW);
      });
    }
  }

  drawResults(w: GameWorld, names: (string | null)[], tick: number): void {
    const fb = this.fb, W = fb.width;
    this.drawWorld(w, names, false);
    fb.shadeRect(0, 0, fb.width, fb.height, 0.3);
    Font.drawCentered(fb, 'RESULTAT', W / 2, 20, GREEN, 3, SHADOW);

    const order = w.ranking();
    if (order.length) {
      const best = w.players[order[0]]!;
      const second = order.length > 1 ? w.players[order[1]]! : null;
      const tie = !!second && second.saved === best.saved && second.dead === best.dead;
      const text = tie ? 'OAVGJORT!' : `VINNARE: ${names[order[0]] ?? PlayerColors.names[order[0]]}!`;
      if (((tick / 20) | 0) % 3 !== 0) Font.drawCentered(fb, text, W / 2, 54, tie ? WHITE : PlayerColors.main[order[0]], 2, SHADOW);
    }
    order.forEach((slot, rank) => {
      const p = w.players[slot]!;
      const y = 84 + rank * 32;
      Font.draw(fb, `${rank + 1}.`, 96, y + 6, WHITE, 2);
      const art = rank === 0 && ((tick / 10) | 0) % 2 === 0 ? Sprites.fall : Sprites.walkA;
      fb.draw(art, 126, y, this.palettes[slot], false, 3);
      Font.draw(fb, names[slot] ?? PlayerColors.names[slot], 152, y + 6, PlayerColors.main[slot], 2, SHADOW);
      Font.draw(fb, `RÄDDADE ${p.saved}`, 300, y + 4, WHITE);
      Font.draw(fb, `DÖDA ${p.dead}`, 300, y + 15, rgb(170, 160, 150));
    });
    const blink = ((tick / 30) | 0) % 2 === 0 ? rgb(255, 236, 140) : rgb(200, 180, 100);
    Font.drawCentered(fb, 'VÄRDEN TRYCKER NY RUNDA PÅ MOBILEN', W / 2, 236, blink);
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
      case 'blocking': art = Sprites.block; break;
      case 'splatting':
        fb.draw(Sprites.splat, z.x - 4, z.y - 2, this.palettes[z.owner]);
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
    fb.draw(art, z.x - 3, z.y - 9, pal, z.dir < 0 && z.state !== 'blocking');
    if (z.bombTimer > 0) Font.drawCentered(fb, String((((z.bombTimer - 1) / 50) | 0) + 1), z.x, z.y - 18, rgb(255, 240, 120), 1, BLACK);
  }

  private drawSludge(tick: number): void {
    const fb = this.fb;
    for (let x = 0; x < fb.width; x++) {
      const wy = SLUDGE_LINE + Math.floor(1.5 + 1.5 * Math.sin(x / 7 + tick / 15));
      fb.set(x, wy, rgb(140, 235, 90));
      fb.fillRect(x, wy + 1, 1, fb.height - wy - 1, rgb(54, 140, 44));
    }
    for (let k = 0; k < 5; k++) {
      const phase = (tick + k * 37) % 90;
      if (phase < 40) {
        const bx = (k * 97 + ((tick / 90) | 0) * 53) % fb.width;
        fb.set(bx, fb.height - 2 - ((phase / 10) | 0), rgb(170, 245, 120));
      }
    }
  }

  private drawExit(e: GridPoint, tick: number): void {
    const fb = this.fb;
    const wall = rgb(62, 74, 66), wallDark = rgb(44, 52, 48);
    fb.fillRect(e.x - 18, e.y - 18, 37, 19, wall);
    for (let yy = e.y - 15; yy <= e.y; yy += 4) fb.fillRect(e.x - 18, yy, 37, 1, wallDark);
    fb.fillRect(e.x - 21, e.y - 22, 43, 4, rgb(90, 40, 60));
    fb.fillRect(e.x + 9, e.y - 30, 5, 8, wallDark);
    for (let k = 0; k < 3; k++) {
      const ph = (((tick / 2) | 0) + k * 20) % 60;
      const sy = e.y - 32 - ((ph / 3) | 0);
      const sx = e.x + 11 + Math.trunc(2 * Math.sin(ph / 6));
      fb.fillRect(sx - 1, sy - 1, 3, 3, mix(rgb(120, 110, 130), rgb(40, 30, 60), ph / 60));
    }
    const glow = 0.5 + 0.5 * Math.sin(tick / 10);
    fb.fillRect(e.x - 5, e.y - 11, 11, 12, rgb(20, 8, 16));
    fb.fillRect(e.x - 4, e.y - 10, 9, 11, mix(rgb(120, 30, 70), rgb(230, 90, 140), glow * 0.5));
    fb.fillRect(e.x - 15, e.y - 14, 5, 4, rgb(220, 230, 120));
    fb.fillRect(e.x + 11, e.y - 14, 5, 4, rgb(220, 230, 120));
    const bob = ((tick / 20) | 0) % 2;
    fb.draw(Sprites.brain, e.x - 7, e.y - 31 - bob, brainPalette, false, 2);
  }

  private drawCrypt(c: GridPoint, slot: number): void {
    const fb = this.fb;
    const stone = rgb(100, 98, 114), dark = rgb(62, 60, 74), col = PlayerColors.main[slot];
    fb.fillRect(c.x - 9, c.y - 12, 19, 13, dark);
    fb.fillRect(c.x - 8, c.y - 11, 17, 12, stone);
    for (let i = 0; i < 6; i++) fb.fillRect(c.x - 11 + i, c.y - 13 - i, 23 - 2 * i, 1, i === 0 ? scaled(col, 0.6) : col);
    fb.fillRect(c.x, c.y - 24, 1, 6, stone);
    fb.fillRect(c.x - 2, c.y - 22, 5, 1, stone);
    fb.fillRect(c.x - 3, c.y - 8, 7, 9, rgb(14, 8, 20));
    fb.fillRect(c.x - 7, c.y - 10, 1, 11, rgb(130, 128, 146));
    fb.fillRect(c.x + 7, c.y - 10, 1, 11, rgb(130, 128, 146));
  }

  private drawCursor(x: number, y: number, color: Pixel): void {
    const fb = this.fb;
    const arms = [[0, -4], [0, -3], [0, -2], [0, 2], [0, 3], [0, 4], [-4, 0], [-3, 0], [-2, 0], [2, 0], [3, 0], [4, 0]];
    for (const [dx, dy] of arms) {
      fb.set(x + dx - 1, y + dy, BLACK);
      fb.set(x + dx + 1, y + dy, BLACK);
      fb.set(x + dx, y + dy - 1, BLACK);
      fb.set(x + dx, y + dy + 1, BLACK);
    }
    for (const [dx, dy] of arms) fb.set(x + dx, y + dy, color);
    fb.set(x, y, color);
  }

  private drawBrackets(x0: number, y0: number, x1: number, y1: number, color: Pixel): void {
    for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      for (let k = 0; k < 3; k++) {
        this.fb.set(cx + k * sx, cy, color);
        this.fb.set(cx, cy + k * sy, color);
      }
    }
  }

  private drawHUD(w: GameWorld, names: (string | null)[]): void {
    const fb = this.fb;
    fb.shadeRect(0, 0, fb.width, 11, 0.3);
    const xs = [3, 101, 283, 381];
    w.players.forEach((p, i) => {
      if (!p) return;
      const c = PlayerColors.main[i], x = xs[i];
      fb.fillRect(x, 2, 7, 7, BLACK);
      fb.fillRect(x + 1, 3, 5, 5, c);
      Font.draw(fb, (names[i] ?? PlayerColors.names[i]).slice(0, 6), x + 10, 2, c);
      Font.draw(fb, String(p.saved).padStart(2, '0'), x + 52, 2, WHITE);
    });
    const secs = Math.max(0, Math.floor((w.timeLeft + 59) / 60));
    Font.drawCentered(fb, `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, fb.width / 2, 2,
      secs <= 30 ? rgb(255, 90, 80) : rgb(230, 220, 200));
  }
}
