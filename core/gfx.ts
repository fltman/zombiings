// Software pixel graphics: colours, a framebuffer, ASCII sprites and a 5x7 bitmap font.
// Everything is drawn into a 960x540 buffer that the shells show scaled up with crisp pixels.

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

/** The screen: 960x540 pixels that the shells show scaled up with crisp pixels. */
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

  /** Darkens a rectangle to about a third (3/8) of its brightness, for panels behind text. */
  shadeRect(x: number, y: number, w: number, h: number, _f = 0.375): void {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    const px = this.pixels;
    for (let yy = y0; yy < y1; yy++) {
      const end = yy * this.width + x1;
      // Shifts instead of per-channel multiplies: 1/4 + 1/8 of each channel. Much cheaper on
      // JavaScriptCore without a JIT (the Apple TV).
      for (let i = yy * this.width + x0; i < end; i++) {
        const p = px[i];
        px[i] = (0xff000000 | (((p >>> 2) & 0x3f3f3f) + ((p >>> 3) & 0x1f1f1f))) >>> 0;
      }
    }
  }

  draw(art: SpriteArt, x: number, y: number, palette: Palette, flip = false, scale = 1): void {
    const aw = art.w, codes = art.codes, W = this.width, px = this.pixels;
    if (scale !== 1) {
      for (let row = 0; row < art.h; row++) {
        for (let col = 0; col < aw; col++) {
          const c = palette[codes[row * aw + col]];
          if (c !== 0) this.fillRect(x + (flip ? aw - 1 - col : col) * scale, y + row * scale, scale, scale, c);
        }
      }
      return;
    }
    // Clip once, then write straight into the pixel array.
    const r0 = Math.max(0, -y), r1 = Math.min(art.h, this.height - y);
    const c0 = Math.max(0, -x), c1 = Math.min(aw, W - x);
    for (let row = r0; row < r1; row++) {
      const src = row * aw, dst = (y + row) * W + x;
      for (let col = c0; col < c1; col++) {
        const c = palette[codes[src + (flip ? aw - 1 - col : col)]];
        if (c !== 0) px[dst + col] = c;
      }
    }
  }

}

// ---------------------------------------------------------------------------------------------
// Sprites

export const Sprites = {
  // Zombies are 12x20, facing right, feet on the bottom row. H hair, h hair highlight, S skin,
  // s dark skin, K eye socket, E eye, M mouth, T tooth, C shirt (player colour), c shirt shadow,
  // D trousers, d trouser shadow, F feet, W bone, w bone shadow.
  walkA: new SpriteArt([
    '...HHHHH....',
    '..HHhHHHH...',
    '..HSSSSSS...',
    '..SSSSKES...',
    '..sSSSSSSS..',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCC....',
    '..cCCCCCSSSS',
    '..cCCCCCsSSs',
    '..cCCCCC....',
    '..cCCCCC....',
    '...ccccc....',
    '...DDdDD....',
    '...DD.dD....',
    '..DD...dD...',
    '..DD...dD...',
    '..Dd....Dd..',
    '.FFF....FFF.',
  ]),
  walkB: new SpriteArt([
    '...HHHHH....',
    '..HHhHHHH...',
    '..HSSSSSS...',
    '..SSSSKES...',
    '..sSSSSSSS..',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCC....',
    '..cCCCCC....',
    '..cCCCCCSSSS',
    '..cCCCCCsSSs',
    '..cCCCCC....',
    '...ccccc....',
    '...DDdDD....',
    '....DdD.....',
    '....DdD.....',
    '....DdD.....',
    '....DdD.....',
    '...FFFFF....',
  ]),
  fall: new SpriteArt([
    '............',
    '............',
    '............',
    'S...HHHH...S',
    'Ss.HHhHHH.sS',
    '.C.HSSSSS.C.',
    '.C.SSSKES.C.',
    '.CcsSSSSScC.',
    '..CsSMTMSC..',
    '..CCsSSsCC..',
    '...CCCCCC...',
    '...cCCCCC...',
    '...cCCCCC...',
    '...cCCCCC...',
    '....ccccc...',
    '...DDdDDD...',
    '..DD....dD..',
    '.DD......dD.',
    '.D........D.',
    'FF........FF',
  ]),
  block: new SpriteArt([
    '....HHHH....',
    '...HHhHHH...',
    '...SSSSSS...',
    '...SESSES...',
    '...SSSSSS...',
    '...SMTTMS...',
    '....sSSs....',
    '.....ss.....',
    '...CCCCCC...',
    'SSCCCCCCCCSS',
    'SsCcCCCCcCsS',
    'S..cCCCCc..S',
    '...cCCCCc...',
    '....cccc....',
    '...DDddDD...',
    '...DD..DD...',
    '...DD..DD...',
    '..DD....DD..',
    '..Dd....dD..',
    '.FFF....FFF.',
  ]),
  digA: new SpriteArt([
    '............',
    '............',
    '............',
    '....HHHHH...',
    '...HHhHHHH..',
    '...HSSSSSS..',
    '..CSSSSKES..',
    '.CCsSSSSSSs.',
    '.CCCsSMTMS..',
    '.cCCCsSSs...',
    '.cCCCCCC....',
    '.cCCCCCCS...',
    '..cCCCCsSS..',
    '..ccccc.SS..',
    '..DDdDD..S..',
    '..DD.dD.....',
    '..DD..dD....',
    '.DD...dD....',
    '.Dd....Dd...',
    'FFF....FFF..',
  ]),
  digB: new SpriteArt([
    '............',
    '............',
    '............',
    '....HHHHH...',
    '...HHhHHHH..',
    '...HSSSSSS..',
    '..CSSSSKES..',
    '.CCsSSSSSSs.',
    '.CCCsSMTMS..',
    '.cCCCsSSs...',
    '.cCCCCCC....',
    '.cCCCCCC....',
    '..cCCCCC....',
    '..cccccsS...',
    '..DDdDD.SS..',
    '..DD.dD..SS.',
    '..DD..dD....',
    '.DD...dD....',
    '.Dd....Dd...',
    'FFF....FFF..',
  ]),
  bashA: new SpriteArt([
    '...HHHHH....',
    '..HHhHHHH...',
    '..HSSSSSS...',
    '..SSSSKES...',
    '..sSSSSSSSS.',
    '..sSSSMMMSS.',
    '...sSSTTSs..',
    '....sSs.....',
    '...CCCCCSSSS',
    '..cCCCCCsSSS',
    '..cCCCCC....',
    '..cCCCCC....',
    '..cCCCCC....',
    '...ccccc....',
    '...DDdDD....',
    '...DD.dD....',
    '..DD...dD...',
    '..DD...dD...',
    '..Dd....Dd..',
    '.FFF....FFF.',
  ]),
  build: new SpriteArt([
    '...HHHHH....',
    '..HHhHHHH...',
    '..HSSSSSS...',
    '..SSSSKES...',
    '..sSSSSSSS..',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCC....',
    '..cCCCCC....',
    '..cCCCCCSS..',
    '..cCCCCCsSWW',
    '..cCCCCC..Ww',
    '...ccccc....',
    '...DDdDD....',
    '...DD.dD....',
    '..DD...dD...',
    '..DD...dD...',
    '..Dd....Dd..',
    '.FFF....FFF.',
  ]),
  climbA: new SpriteArt([
    '..........SS',
    '...HHHHH..Ss',
    '..HHhHHHH.S.',
    '..HSSSSSS.S.',
    '..SSSSKES.S.',
    '..sSSSSSSSS.',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCCC...',
    '..cCCCCCCC..',
    '..cCCCCCCSS.',
    '..cCCCCCCsS.',
    '..cCCCCCC...',
    '...cccccc...',
    '...DDdDDD...',
    '....DdDD....',
    '....DdDDDD..',
    '....Dd..DD..',
    '...FFF..FFF.',
  ]),
  climbB: new SpriteArt([
    '............',
    '...HHHHH....',
    '..HHhHHHH.SS',
    '..HSSSSSS.Ss',
    '..SSSSKES.S.',
    '..sSSSSSSSS.',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCCC...',
    '..cCCCCCCC..',
    '..cCCCCCC...',
    '..cCCCCCCSS.',
    '..cCCCCCCsS.',
    '...cccccc...',
    '...DDdDDD...',
    '....DdDDDD..',
    '....Dd..DD..',
    '....DdDD....',
    '...FFFFFF...',
  ]),
  mineA: new SpriteArt([
    '....W.......',
    '...HWHHH....',
    '..HHWHHHH...',
    '..HSWSSSS...',
    '..SSWSKES...',
    '..sSSSSSSS..',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '...CCCSs....',
    '..cCCCCS....',
    '..cCCCCC....',
    '..cCCCCC....',
    '..cCCCCC....',
    '...ccccc....',
    '...DDdDD....',
    '...DD.dD....',
    '..DD...dD...',
    '..DD...dD...',
    '..Dd....Dd..',
    '.FFF....FFF.',
  ]),
  mineB: new SpriteArt([
    '...HHHHH....',
    '..HHhHHHH...',
    '..HSSSSSS...',
    '..SSSSKES...',
    '..sSSSSSSS..',
    '..sSSSMTMS..',
    '...sSSSSs...',
    '....sSs.....',
    '...CCCCC....',
    '..cCCCCC....',
    '..cCCCCCSS..',
    '..cCCCCCsSW.',
    '..cCCCCC..WW',
    '...ccccc...w',
    '...DDdDD....',
    '...DD.dD....',
    '..DD...dD...',
    '..DD...dD...',
    '..Dd....Dd..',
    '.FFF....FFF.',
  ]),
  splat: new SpriteArt([
    '..s..ss...s..s....',
    '.sSs.sSSs.sSs.ss..',
    'sSSSsSCCCSSSSsSSs.',
    'SSSCCCCCDDCCSSSSSs',
    '.SSSCCCDDDDCCSSSS.',
    '..sss..FF..FF.ss..',
  ]),
  brain: new SpriteArt([
    '...PPpPPpPP...',
    '..PPpPPPpPPP..',
    '.PpPPpPpPPpPP.',
    'PPPpPPPpPPPpPP',
    'PpPPpPPPpPPpPP',
    '.PPpPPpPPpPPP.',
    '..pPPPpPPPpp..',
    '....pppppp....',
  ]),
};
export function zombiePalette(player: Pixel): Palette {
  return makePalette({
    H: rgb(46, 56, 36),
    h: rgb(72, 86, 52),
    S: rgb(126, 176, 96),
    s: rgb(92, 136, 70),
    K: rgb(52, 70, 40),
    E: rgb(255, 64, 48),
    M: rgb(58, 26, 30),
    T: rgb(236, 230, 210),
    C: player,
    c: scaled(player, 0.72),
    D: scaled(player, 0.55),
    d: scaled(player, 0.4),
    F: rgb(28, 24, 30),
    W: rgb(230, 220, 200),
    w: rgb(176, 164, 144),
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
