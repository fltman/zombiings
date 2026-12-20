// Destructible terrain and the random level generator.
import { mix, rgb, type Pixel } from './gfx';

export const enum Material {
  Empty = 0,
  Dirt = 1,
  Stone = 2, // cannot be dug, bashed or blown up
  Bridge = 3, // laid by "Armbro"; behaves like dirt
}

export interface GridPoint {
  x: number;
  y: number;
}

/** Small fast PRNG (mulberry32). */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  nextU32(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** Uniform in [0, 1). */
  unit(): number {
    return this.nextU32() / 4294967296;
  }
  /** Uniform integer in [0, n). */
  below(n: number): number {
    return n <= 0 ? 0 : Math.floor(this.unit() * n);
  }
  shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.below(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
}

/** Smooth value noise with separate cell width and height (wide cells give ledge-shaped terrain). */
class ValueNoise {
  private readonly gw: number;
  private readonly gh: number;
  private readonly grid: Float64Array;

  constructor(width: number, height: number, private readonly cellW: number, private readonly cellH: number, rng: Rng) {
    this.gw = Math.floor(width / cellW) + 2;
    this.gh = Math.floor(height / cellH) + 2;
    this.grid = new Float64Array(this.gw * this.gh);
    for (let i = 0; i < this.grid.length; i++) this.grid[i] = rng.unit();
  }

  sample(x: number, y: number): number {
    const fx = x / this.cellW, fy = y / this.cellH;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const g = (a: number, b: number) => this.grid[Math.min(this.gh - 1, b) * this.gw + Math.min(this.gw - 1, a)];
    const top = g(ix, iy) + (g(ix + 1, iy) - g(ix, iy)) * sx;
    const bottom = g(ix, iy + 1) + (g(ix + 1, iy + 1) - g(ix, iy + 1)) * sx;
    return top + (bottom - top) * sy;
  }
}

/**
 * Pixel terrain. `composite` is the background with the terrain on top and is kept up to date as
 * pixels change, so drawing a frame starts with a plain copy of it.
 */
export class Terrain {
  readonly mat: Uint8Array;
  readonly color: Uint32Array;
  readonly background: Uint32Array;
  readonly composite: Uint32Array;

  constructor(readonly width: number, readonly height: number) {
    const n = width * height;
    this.mat = new Uint8Array(n);
    this.color = new Uint32Array(n);
    this.background = new Uint32Array(n);
    this.composite = new Uint32Array(n);
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  /** Left/right edges count as solid walls; above and below the level is open. */
  isSolid(x: number, y: number): boolean {
    if (x < 0 || x >= this.width) return true;
    if (y < 0 || y >= this.height) return false;
    return this.mat[y * this.width + x] !== Material.Empty;
  }

  isStone(x: number, y: number): boolean {
    if (x < 0 || x >= this.width) return true;
    if (y < 0 || y >= this.height) return false;
    return this.mat[y * this.width + x] === Material.Stone;
  }

  /** Removes one diggable pixel; returns its colour, or -1 if nothing was removed. */
  clear(x: number, y: number): number {
    if (!this.inBounds(x, y)) return -1;
    const i = y * this.width + x;
    const m = this.mat[i];
    if (m === Material.Empty || m === Material.Stone) return -1;
    this.mat[i] = Material.Empty;
    this.composite[i] = this.background[i];
    return this.color[i];
  }

  setBridge(x: number, y: number, c: Pixel): void {
    if (!this.inBounds(x, y)) return;
    const i = y * this.width + x;
    if (this.mat[i] !== Material.Empty) return;
    this.mat[i] = Material.Bridge;
    this.color[i] = c;
    this.composite[i] = c;
  }

  clearCircle(cx: number, cy: number, r: number): Pixel[] {
    const removed: Pixel[] = [];
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        const c = this.clear(x, y);
        if (c >= 0) removed.push(c);
      }
    }
    return removed;
  }

  rebuildComposite(): void {
    for (let i = 0; i < this.mat.length; i++) {
      this.composite[i] = this.mat[i] === Material.Empty ? this.background[i] : this.color[i];
    }
  }
}

export interface LevelLayout {
  /** Foot positions of the four crypt doors (the floor is the row below). */
  crypts: GridPoint[];
  /** Foot position of the factory door. */
  exit: GridPoint;
}

export const CRYPT_XS = [72, 300, 660, 888];
export const CRYPT_FOOT_Y = 102;

/**
 * Builds a random level that is mirrored left/right, so the two outer and the two inner crypts face
 * exactly the same terrain.
 */
export function generateLevel(seed: number, W: number, H: number): { terrain: Terrain; layout: LevelLayout } {
  const rng = new Rng(seed);
  const terrain = new Terrain(W, H);
  terrain.background.set(makeBackground(W, H, seed));

  const n1 = new ValueNoise(W, H, 92, 32, rng);
  const n2 = new ValueNoise(W, H, 36, 18, rng);
  const n3 = new ValueNoise(W, H, 9, 6, rng); // fine detail along the edges
  const half = W / 2;
  const mat = terrain.mat;
  const fill = (x: number, y: number, w: number, h: number, m: Material) => {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
    for (let yy = y0; yy < y1; yy++) mat.fill(m, yy * W + x0, yy * W + x1);
  };

  for (let y = 60; y < H - 16; y++) {
    const t = (y - 60) / (H - 60);
    let bias = -0.3 + 0.4 * t;
    if (y > H - 72) bias += 0.12;
    for (let x = 0; x < half; x++) {
      const n = 0.62 * n1.sample(x, y) + 0.32 * n2.sample(x, y) + 0.06 * n3.sample(x, y);
      if (n + bias > 0.5) {
        mat[y * W + x] = Material.Dirt;
        mat[y * W + (W - 1 - x)] = Material.Dirt;
      }
    }
  }

  // A few blocks of stone that cannot be dug through.
  for (let k = 0; k < 4; k++) {
    const bw = 16 + rng.below(28), bh = 12 + rng.below(16);
    const bx = 16 + rng.below(half - bw - 32);
    const by = 160 + rng.below(H - 240 - bh);
    fill(bx, by, bw, bh, Material.Stone);
    fill(W - bx - bw, by, bw, bh, Material.Stone);
  }

  // Crypts: open space around the door and a platform with a low dirt wall at each end. The horde
  // paces on the platform until its player makes the first move.
  const crypts: GridPoint[] = [];
  for (const cx of CRYPT_XS) {
    fill(cx - 52, 24, 106, CRYPT_FOOT_Y - 24 + 1, Material.Empty);
    fill(cx - 44, CRYPT_FOOT_Y + 1, 90, 12, Material.Dirt);
    fill(cx - 44, CRYPT_FOOT_Y - 16, 8, 17, Material.Dirt);
    fill(cx + 38, CRYPT_FOOT_Y - 16, 8, 17, Material.Dirt);
    crypts.push({ x: cx, y: CRYPT_FOOT_Y });
  }

  // The brain factory sits at the bottom centre on a stone pad.
  const ex = W / 2, ey = H - 80;
  fill(ex - 60, ey - 72, 122, 73, Material.Empty);
  fill(ex - 68, ey + 1, 138, 10, Material.Stone);
  fill(ex - 60, ey + 11, 122, H - 16 - (ey + 11), Material.Dirt);

  colorize(terrain, rng);
  return { terrain, layout: { crypts, exit: { x: ex, y: ey } } };
}

function colorize(t: Terrain, rng: Rng): void {
  const W = t.width, H = t.height;
  const dirt = [rgb(96, 66, 60), rgb(84, 58, 56), rgb(108, 76, 64), rgb(76, 52, 52)];
  const grass = [rgb(132, 196, 92), rgb(104, 164, 76), rgb(84, 134, 66), rgb(70, 108, 58), rgb(82, 72, 58)];
  const coarse = new ValueNoise(W, H, 12, 8, rng);
  const fine = new ValueNoise(W, H, 3, 2, rng);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const m = t.mat[i];
      if (m === Material.Dirt) {
        // Grass on top: how far down from open air is this pixel?
        let depth = 0;
        while (depth < 5 && y - depth - 1 >= 0 && t.mat[i - (depth + 1) * W] !== Material.Empty) depth++;
        const tuft = (x * 7 + ((x / 3) | 0) * 13) % 5 === 0 ? 1 : 0; // ragged lower edge of the grass
        if (depth < 4 + tuft) {
          t.color[i] = grass[Math.min(4, depth)];
        } else {
          const n = 0.7 * coarse.sample(x, y) + 0.3 * fine.sample(x, y);
          let c = dirt[Math.min(3, Math.floor(n * 4))];
          const r = rng.below(1000);
          if (r < 3) c = rgb(214, 204, 180); // old bones
          else if (r < 9) c = rgb(128, 120, 120); // pebbles
          else if (r < 14) c = rgb(124, 90, 74); // light grains
          t.color[i] = c;
        }
      } else if (m === Material.Stone) {
        // Bricks 24x10 with thin mortar, a light top edge and a dark bottom edge.
        const row = Math.floor(y / 10), by = y % 10;
        const bx = (x + (row % 2) * 12) % 24;
        let c: Pixel;
        if (by === 0 || bx === 0) c = rgb(60, 60, 74);
        else if (by === 1) c = rgb(146, 146, 162);
        else if (by === 9 || bx === 23) c = rgb(92, 92, 108);
        else c = (x * 3 + y * 5) % 23 === 0 ? rgb(128, 128, 144) : rgb(112, 112, 128);
        t.color[i] = c;
      }
    }
  }
  t.rebuildComposite();
}

/**
 * Night sky, moon, a graveyard on the hills and toxic sludge at the bottom. `k` scales the sizes:
 * 1 for the 960x540 game screen; the icons pass their own.
 */
export function makeBackground(W: number, H: number, seed: number, moonX = W / 2, k = H / 540): Uint32Array {
  const rng = new Rng(seed + 77);
  const bg = new Uint32Array(W * H);
  const top = rgb(12, 8, 30), bottom = rgb(58, 28, 70);
  for (let y = 0; y < H; y++) bg.fill(mix(top, bottom, y / (H - 1)), y * W, (y + 1) * W);
  const stars = Math.round((W * H) / 1100);
  for (let n = 0; n < stars; n++) {
    const x = rng.below(W), y = rng.below(Math.floor((H * 2) / 3));
    const b = 110 + rng.below(146);
    bg[y * W + x] = rgb(b, b, b + 20);
    if (b > 240 && k >= 0.75 && x + 1 < W && y + 1 < H) {
      // A few bright stars get a small cross.
      const dim = rgb(b * 0.5, b * 0.5, b * 0.6);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (x + dx >= 0 && y + dy >= 0) bg[(y + dy) * W + x + dx] = dim;
    }
  }

  // Moon with a soft halo (in a level it sits between the two inner crypts).
  const mx = Math.round(moonX), my = Math.round(84 * k), mr = Math.round(36 * k);
  const moon = rgb(232, 226, 190), moonShade = rgb(206, 200, 166), crater = rgb(196, 190, 156);
  const craters = [[-12, -12, 5.5], [12, 10, 4], [-4, 18, 3], [18, -16, 2.5], [-20, 6, 2], [4, -2, 2]];
  for (let y = my - mr - 6; y <= my + mr + 6; y++) {
    for (let x = mx - mr - 6; x <= mx + mr + 6; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const d2 = (x - mx) ** 2 + (y - my) ** 2;
      if (d2 <= mr * mr) {
        // Lit from the upper left: a darker rim towards the lower right.
        let c = (x - mx) + (y - my) > mr * 0.9 ? moonShade : moon;
        for (const [cx, cy, r] of craters) {
          if ((x - mx - cx * k) ** 2 + (y - my - cy * k) ** 2 < (r * k) ** 2) c = crater;
        }
        bg[y * W + x] = c;
      } else if (d2 <= (mr + 6 * k) ** 2) {
        bg[y * W + x] = mix(bg[y * W + x], moon, d2 <= (mr + 3 * k) ** 2 ? 0.2 : 0.1);
      }
    }
  }

  // Two layers of hills, with tombstones on the far one.
  const farHill = (x: number) => Math.floor(H * 0.62 + 20 * k * Math.sin(x / (74 * k)) + 12 * k * Math.sin(x / (26 * k) + 1.3));
  const farColor = rgb(34, 20, 48), nearColor = rgb(26, 14, 36);
  for (let x = 0; x < W; x++) for (let y = Math.max(0, farHill(x)); y < H; y++) bg[y * W + x] = farColor;
  const stones = Math.round(W / (22 * k));
  for (let n = 0; n < stones; n++) {
    const w = Math.round((6 + rng.below(6)) * k), h = Math.round((8 + rng.below(8)) * k);
    const x = rng.below(Math.max(1, W - w));
    const base = farHill(x + (w >> 1));
    for (let yy = base - h; yy <= base; yy++) {
      if (yy < 0 || yy >= H) continue;
      for (let xx = x; xx < x + w && xx < W; xx++) {
        // Rounded top corners.
        if (yy - (base - h) < 2 * k && (xx - x < 2 * k - (yy - (base - h)) || x + w - 1 - xx < 2 * k - (yy - (base - h)))) continue;
        bg[yy * W + xx] = farColor;
      }
    }
    if (rng.below(3) === 0) {
      const cx = x + (w >> 1), arm = Math.max(1, Math.round(2 * k)), stem = Math.max(1, Math.round(k));
      for (let yy = base - h - Math.round(8 * k); yy < base - h; yy++)
        for (let xx = cx; xx < cx + stem; xx++) if (yy >= 0 && xx < W) bg[yy * W + xx] = farColor;
      const armY = base - h - Math.round(6 * k);
      for (let yy = armY; yy < armY + stem; yy++)
        for (let xx = cx - arm; xx < cx + stem + arm; xx++) if (yy >= 0 && xx >= 0 && xx < W) bg[yy * W + xx] = farColor;
    }
  }
  for (let x = 0; x < W; x++) {
    const h2 = Math.floor(H * 0.75 + 16 * k * Math.sin(x / (58 * k) + 2) + 8 * k * Math.sin(x / (18 * k)));
    for (let y = Math.max(0, h2); y < H; y++) bg[y * W + x] = nearColor;
  }

  // Sludge.
  const sludge = Math.max(2, Math.round(16 * k));
  for (let y = H - sludge; y < H; y++) {
    const c = y === H - sludge ? rgb(120, 220, 80) : mix(rgb(50, 130, 40), rgb(24, 70, 26), (y - (H - sludge)) / sludge);
    bg.fill(c, y * W, (y + 1) * W);
  }
  return bg;
}
