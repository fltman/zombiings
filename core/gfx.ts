// Software pixel graphics: colours, a framebuffer, ASCII sprites and a 5x7 bitmap font.
// Everything is drawn into a 480x270 buffer that the shells show scaled up with crisp pixels.

/** A pixel as a uint32 whose bytes in memory are R, G, B, A (little-endian). */
export type Pixel = number;

export function rgb(r: number, g: number, b: number): Pixel {
  r = r < 0 ? 0 : r > 255 ? 255 : r | 0;
  g = g < 0 ? 0 : g > 255 ? 255 : g | 0;
  b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
}

export const red = (p: Pixel) => p & 255;
export const green = (p: Pixel) => (p >>> 8) & 255;
export const blue = (p: Pixel) => (p >>> 16) & 255;

/** Multiply brightness (0 = black, 1 = unchanged). */
export function scaled(p: Pixel, f: number): Pixel {
  return rgb(red(p) * f, green(p) * f, blue(p) * f);
}

/** Linear blend from p towards o by t (0..1). */
export function mix(p: Pixel, o: Pixel, t: number): Pixel {
  return rgb(
    red(p) + (red(o) - red(p)) * t,
    green(p) + (green(o) - green(p)) * t,
    blue(p) + (blue(o) - blue(p)) * t,
  );
}

export const PlayerColors = {
  main: [rgb(232, 74, 74), rgb(74, 140, 255), rgb(242, 208, 59), rgb(184, 104, 240)],
  hex: ['#e84a4a', '#4a8cff', '#f2d03b', '#b868f0'],
  names: ['RÖD', 'BLÅ', 'GUL', 'LILA'],
};

/** Pixel art written as ASCII rows; '.' is transparent, other characters are looked up in a palette. */
export class SpriteArt {
  readonly w: number;
  readonly h: number;
  readonly codes: Uint8Array;

  constructor(rows: string[]) {
    this.h = rows.length;
    this.w = Math.max(...rows.map((r) => r.length));
    this.codes = new Uint8Array(this.w * this.h).fill(46);
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) this.codes[y * this.w + x] = row.charCodeAt(x);
    });
  }
}

/** Palette indexed by ASCII code; 0 means "not drawn". */
export type Palette = Uint32Array;

export function makePalette(entries: Record<string, Pixel>): Palette {
  const p = new Uint32Array(128);
  for (const [ch, c] of Object.entries(entries)) p[ch.charCodeAt(0)] = c;
  return p;
}

export function mapPalette(p: Palette, f: (c: Pixel) => Pixel): Palette {
  const out = new Uint32Array(128);
  for (let i = 0; i < 128; i++) if (p[i] !== 0) out[i] = f(p[i]);
  return out;
}

export class Framebuffer {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint32Array;
  /** The same memory as bytes, RGBA order: hand this to a canvas or to CoreGraphics. */
  readonly bytes: Uint8Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint32Array(width * height);
    this.bytes = new Uint8Array(this.pixels.buffer);
  }

  set(x: number, y: number, c: Pixel): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.pixels[y * this.width + x] = c;
  }

  fillRect(x: number, y: number, w: number, h: number, c: Pixel): void {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    for (let yy = y0; yy < y1; yy++) {
      const row = yy * this.width;
      this.pixels.fill(c, row + x0, row + x1);
    }
  }

  shadeRect(x: number, y: number, w: number, h: number, f: number): void {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    for (let yy = y0; yy < y1; yy++) {
      const row = yy * this.width;
      for (let xx = x0; xx < x1; xx++) {
        const p = this.pixels[row + xx];
        // Inline darken: scale each channel, keep alpha.
        this.pixels[row + xx] =
          (0xff000000 | ((((p >>> 16) & 255) * f) << 16) | ((((p >>> 8) & 255) * f) << 8) | ((p & 255) * f)) >>> 0;
      }
    }
  }

  draw(art: SpriteArt, x: number, y: number, palette: Palette, flip = false, scale = 1): void {
    for (let row = 0; row < art.h; row++) {
      for (let col = 0; col < art.w; col++) {
        const code = art.codes[row * art.w + col];
        if (code === 46) continue;
        const c = palette[code];
        if (c === 0) continue;
        const cx = flip ? art.w - 1 - col : col;
        if (scale === 1) this.set(x + cx, y + row, c);
        else this.fillRect(x + cx * scale, y + row * scale, scale, scale, c);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Sprites

export const Sprites = {
  // Zombies are 6x10, facing right, feet on the bottom row.
  // H hair, S skin, s dark skin, E eye, C shirt (player colour), D trousers, F feet, W bone.
  walkA: new SpriteArt(['..HHH.', '..SSE.', '..SSSs', '...C..', '.CCCSS', '.CCC..', '..DD..', '..DD..', '.D..D.', '.F..F.']),
  walkB: new SpriteArt(['..HHH.', '..SSE.', '..SSSs', '...C..', '.CCC..', '.CCCSS', '..DD..', '..DD..', '..DD..', '..FF..']),
  fall: new SpriteArt(['S.HHH.', 'S.SSE.', 'C.SSSs', 'CCCC..', '.CCC..', '.CCC..', '..DD..', '..DD..', '.D..D.', 'F....F']),
  block: new SpriteArt(['..HH..', '.SEES.', '.SssS.', '..CC..', 'SCCCCS', 'S.CC.S', '..DD..', '..DD..', '.D..D.', '.F..F.']),
  digA: new SpriteArt(['......', '..HHH.', '..SSE.', '.CCSSs', '.CCCC.', '.CCCS.', '..D.S.', '..DD..', '.D..D.', '.F..F.']),
  digB: new SpriteArt(['......', '..HHH.', '..SSE.', '.CCSSs', '.CCCC.', '.CCC..', '..DDS.', '..DD.S', '.D..D.', '.F..F.']),
  bashA: new SpriteArt(['..HHH.', '..SSE.', '..SSSs', '...CSS', '.CCC..', '.CCC..', '..DD..', '..DD..', '.D..D.', '.F..F.']),
  build: new SpriteArt(['..HHH.', '..SSE.', '..SSSs', '...C..', '.CCC..', '.CCCWW', '..DD..', '..DD..', '.D..D.', '.F..F.']),
  splat: new SpriteArt(['.s.ss.s.', 'sSSCSSSs', 'SSCCCSSS']),
  brain: new SpriteArt(['.PpPpP.', 'PPpPPpP', 'PpPPpPP', '.pPPPp.']),
};

export function zombiePalette(player: Pixel): Palette {
  return makePalette({
    H: rgb(46, 56, 36),
    S: rgb(126, 176, 96),
    s: rgb(92, 136, 70),
    E: rgb(255, 64, 48),
    C: player,
    D: scaled(player, 0.55),
    F: rgb(28, 24, 30),
    W: rgb(230, 220, 200),
  });
}

export const brainPalette = makePalette({ P: rgb(240, 140, 170), p: rgb(186, 86, 120) });

// ---------------------------------------------------------------------------------------------
// Font

const GLYPH_SOURCE: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  // Å, Ä and Ö are full-height letters with their marks drawn above the line.
  Å: ['..#..', '.#.#.', '.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  Ä: ['.#.#.', '.....', '.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  Ö: ['.#.#.', '.....', '.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '-': ['.....', '.....', '.....', '.###.', '.....', '.....', '.....'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
};

const GLYPHS = new Map<string, number[]>(
  Object.entries(GLYPH_SOURCE).map(([ch, rows]) => [
    ch,
    rows.map((row) => {
      let v = 0;
      for (let i = 0; i < 5; i++) if (row[i] === '#') v |= 1 << (4 - i);
      return v;
    }),
  ]),
);

export const NAME_CHARACTERS = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZÅÄÖ0123456789 ');

export const Font = {
  advance: 6,
  height: 7,

  width(s: string, scale = 1): number {
    return Math.max(0, [...s].length * 6 - 1) * scale;
  },

  draw(fb: Framebuffer, s: string, x: number, y: number, color: Pixel, scale = 1, shadow?: Pixel): void {
    if (shadow !== undefined) Font.draw(fb, s, x + scale, y + scale, shadow, scale);
    let cx = x;
    for (const ch of s.toUpperCase()) {
      const rows = ch === ' ' ? undefined : GLYPHS.get(ch) ?? GLYPHS.get('?');
      if (rows) {
        const top = y - (rows.length - 7) * scale;
        rows.forEach((bits, ry) => {
          for (let col = 0; col < 5; col++) {
            if (!(bits & (1 << (4 - col)))) continue;
            if (scale === 1) fb.set(cx + col, top + ry, color);
            else fb.fillRect(cx + col * scale, top + ry * scale, scale, scale, color);
          }
        });
      }
      cx += 6 * scale;
    }
  },

  drawCentered(fb: Framebuffer, s: string, cx: number, y: number, color: Pixel, scale = 1, shadow?: Pixel): void {
    Font.draw(fb, s, cx - ((Font.width(s, scale) / 2) | 0), y, color, scale, shadow);
  },
};
