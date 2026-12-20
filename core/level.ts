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

export const CRYPT_XS = [36, 150, 330, 444];
export const CRYPT_FOOT_Y = 51;

/**
 * Builds a random level that is mirrored left/right, so the two outer and the two inner crypts face
 * exactly the same terrain.
 */
export function generateLevel(seed: number, W: number, H: number): { terrain: Terrain; layout: LevelLayout } {
  const rng = new Rng(seed);
  const terrain = new Terrain(W, H);
  terrain.background.set(makeBackground(W, H, seed));

  const n1 = new ValueNoise(W, H, 46, 16, rng);
  const n2 = new ValueNoise(W, H, 18, 9, rng);
  const half = W / 2;
  const mat = terrain.mat;
  const fill = (x: number, y: number, w: number, h: number, m: Material) => {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
    for (let yy = y0; yy < y1; yy++) mat.fill(m, yy * W + x0, yy * W + x1);
  };

  for (let y = 30; y < H - 8; y++) {
    const t = (y - 30) / (H - 30);
    let bias = -0.3 + 0.4 * t;
    if (y > H - 36) bias += 0.12;
    for (let x = 0; x < half; x++) {
      const n = 0.65 * n1.sample(x, y) + 0.35 * n2.sample(x, y);
      if (n + bias > 0.5) {
        mat[y * W + x] = Material.Dirt;
        mat[y * W + (W - 1 - x)] = Material.Dirt;
      }
    }
  }

  // A few blocks of stone that cannot be dug through.
  for (let k = 0; k < 4; k++) {
    const bw = 8 + rng.below(14), bh = 6 + rng.below(8);
    const bx = 8 + rng.below(half - bw - 16);
    const by = 80 + rng.below(H - 120 - bh);
    fill(bx, by, bw, bh, Material.Stone);
    fill(W - bx - bw, by, bw, bh, Material.Stone);
  }

  // Crypts: open space around the door and a platform with a low dirt wall at each end. The horde
  // paces on the platform until its player makes the first move.
  const crypts: GridPoint[] = [];
  for (const cx of CRYPT_XS) {
    fill(cx - 26, 12, 53, CRYPT_FOOT_Y - 12 + 1, Material.Empty);
    fill(cx - 22, CRYPT_FOOT_Y + 1, 45, 6, Material.Dirt);
    fill(cx - 22, CRYPT_FOOT_Y - 8, 4, 9, Material.Dirt);
    fill(cx + 19, CRYPT_FOOT_Y - 8, 4, 9, Material.Dirt);
    crypts.push({ x: cx, y: CRYPT_FOOT_Y });
  }

  // The brain factory sits at the bottom centre on a stone pad.
  const ex = W / 2, ey = H - 40;
  fill(ex - 30, ey - 36, 61, 37, Material.Empty);
  fill(ex - 34, ey + 1, 69, 5, Material.Stone);
  fill(ex - 30, ey + 6, 61, H - 8 - (ey + 6), Material.Dirt);

  colorize(terrain, rng);
  return { terrain, layout: { crypts, exit: { x: ex, y: ey } } };
}

function colorize(t: Terrain, rng: Rng): void {
  const W = t.width, H = t.height;
  const dirt = [rgb(96, 66, 60), rgb(84, 58, 56), rgb(108, 76, 64), rgb(76, 52, 52)];
  const colorNoise = new ValueNoise(W, H, 6, 4, rng);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const m = t.mat[i];
      if (m === Material.Dirt) {
        const above1 = y > 0 && t.mat[i - W] === 0;
        const above2 = y > 1 && t.mat[i - 2 * W] === 0;
        if (above1) t.color[i] = rgb(92, 140, 70);
        else if (above2) t.color[i] = rgb(66, 104, 56);
        else {
          let c = dirt[Math.min(3, Math.floor(colorNoise.sample(x, y) * 4))];
          const r = rng.below(1000);
          if (r < 6) c = rgb(214, 204, 180); // old bones
          else if (r < 16) c = rgb(128, 120, 120); // pebbles
          t.color[i] = c;
        }
      } else if (m === Material.Stone) {
        const row = Math.floor(y / 5);
        const brickX = (x + (row % 2) * 6) % 12;
        const mortar = y % 5 === 0 || brickX === 0;
        t.color[i] = mortar ? rgb(64, 64, 78) : (x + y) % 7 === 0 ? rgb(132, 132, 148) : rgb(112, 112, 128);
      }
    }
  }
  t.rebuildComposite();
}

/** Night sky, moon, a graveyard on the hills and toxic sludge at the bottom. */
export function makeBackground(W: number, H: number, seed: number, moonX = W / 2): Uint32Array {
  const rng = new Rng(seed + 77);
  const bg = new Uint32Array(W * H);
  const top = rgb(12, 8, 30), bottom = rgb(58, 28, 70);
  for (let y = 0; y < H; y++) bg.fill(mix(top, bottom, y / (H - 1)), y * W, (y + 1) * W);
  for (let k = 0; k < 140; k++) {
    const x = rng.below(W), y = rng.below(Math.floor((H * 2) / 3));
    const b = 120 + rng.below(136);
    bg[y * W + x] = rgb(b, b, b + 20);
  }

  // Moon with a soft halo (in a level it sits between the two inner crypts).
  const mx = Math.round(moonX), my = 42, mr = 18;
  const moon = rgb(232, 226, 190);
  const craters = [[mx - 6, my - 6, 16], [mx + 6, my + 6, 9], [mx - 2, my + 9, 5], [mx + 9, my - 8, 4]];
  for (let y = my - mr - 3; y <= my + mr + 3; y++) {
    for (let x = mx - mr - 3; x <= mx + mr + 3; x++) {
      const d2 = (x - mx) ** 2 + (y - my) ** 2;
      if (d2 <= mr * mr) {
        let c = moon;
        for (const [cx, cy, r2] of craters) if ((x - cx) ** 2 + (y - cy) ** 2 < r2) c = rgb(200, 194, 160);
        bg[y * W + x] = c;
      } else if (d2 <= (mr + 3) ** 2) {
        bg[y * W + x] = mix(bg[y * W + x], moon, 0.15);
      }
    }
  }

  // Two layers of hills, with tombstones on the far one.
  const farHill = (x: number) => Math.floor(H * 0.62 + 10 * Math.sin(x / 37) + 6 * Math.sin(x / 13 + 1.3));
  const farColor = rgb(34, 20, 48), nearColor = rgb(26, 14, 36);
  for (let x = 0; x < W; x++) for (let y = Math.max(0, farHill(x)); y < H; y++) bg[y * W + x] = farColor;
  for (let k = 0; k < 22; k++) {
    const x = rng.below(W - 6);
    const base = farHill(x + 2);
    const w = 3 + rng.below(3), h = 4 + rng.below(4);
    for (let yy = base - h; yy <= base; yy++) {
      if (yy < 0 || yy >= H) continue;
      for (let xx = x; xx < x + w && xx < W; xx++) {
        if (yy === base - h && (xx === x || xx === x + w - 1)) continue;
        bg[yy * W + xx] = farColor;
      }
    }
    if (rng.below(3) === 0) {
      const cx = x + Math.floor(w / 2);
      for (let yy = base - h - 4; yy < base - h; yy++) if (yy >= 0) bg[yy * W + cx] = farColor;
      const armY = base - h - 3;
      if (armY >= 0) for (let xx = cx - 1; xx <= cx + 1; xx++) if (xx >= 0 && xx < W) bg[armY * W + xx] = farColor;
    }
  }
  for (let x = 0; x < W; x++) {
    const h2 = Math.floor(H * 0.75 + 8 * Math.sin(x / 29 + 2) + 4 * Math.sin(x / 9));
    for (let y = Math.max(0, h2); y < H; y++) bg[y * W + x] = nearColor;
  }

  // Sludge.
  for (let y = H - 8; y < H; y++) {
    const c = y === H - 8 ? rgb(120, 220, 80) : mix(rgb(50, 130, 40), rgb(24, 70, 26), (y - (H - 8)) / 8);
    bg.fill(c, y * W, (y + 1) * W);
  }
  return bg;
}
