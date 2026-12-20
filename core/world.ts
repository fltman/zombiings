// The simulation for one round. Runs at a fixed 60 ticks per second.
import { PlayerColors, rgb, type Pixel } from './gfx';
import { generateLevel, Rng, type GridPoint, type LevelLayout, type Terrain } from './level';

export const enum Skill {
  Gnag = 0, // tunnels sideways
  Grav = 1, // digs straight down
  Bro = 2, // builds a rising bridge out of its own arms
  Hjarnlos = 3, // stands still and turns everyone around
  Bomb = 4, // explodes after a countdown
}
export const SKILL_TITLES = ['GNAGARE', 'GRÄVARE', 'ARMBRO', 'HJÄRNLÖS', 'STINKBOMB'];
export const SKILL_COUNT = 5;

export type ZState =
  | 'walking' | 'falling' | 'digging' | 'bashing' | 'building' | 'blocking' | 'exiting' | 'splatting' | 'dead' | 'saved';

export class Zombie {
  state: ZState = 'walking';
  fall = 0;
  tick = 0;
  anim = 0;
  bricks = 0;
  bombTimer = 0; // 0 = no bomb
  /** 0–19: its place in the owner's release order, shown as 1–20 on the phone and the TV. */
  num = 0;

  /** (x, y) is the pixel the feet stand in; the ground is at y + 1. */
  constructor(readonly id: number, readonly owner: number, public x: number, public y: number, public dir: number) {}

  get isAlive(): boolean {
    return this.state !== 'dead' && this.state !== 'saved';
  }
  /** Alive and still controllable (not on its way in through the door or splatting). */
  get isActive(): boolean {
    return this.isAlive && this.state !== 'exiting' && this.state !== 'splatting';
  }
}

export interface PlayerState {
  slot: number;
  crypt: GridPoint;
  cursorX: number;
  cursorY: number;
  selected: Skill;
  inventory: number[];
  spawned: number;
  saved: number;
  dead: number;
  /** The zombie (by num) the player has picked on the phone. */
  picked: number;
  /** World tick when the pick last changed, so the TV can make the new pick stand out. */
  pickTick: number;
  /** Aims with a cursor instead of picking (the web host's local mouse player). */
  usesCursor: boolean;
}

export interface Brain { x: number; y: number; phase: number }
export interface Particle { x: number; y: number; vx: number; vy: number; color: Pixel; life: number }
export interface FloatText { x: number; y: number; text: string; color: Pixel; life: number }

export type WorldEvent =
  | { kind: 'assigned'; slot: number }
  | { kind: 'missed'; slot: number }
  | { kind: 'brain'; slot: number; skill: Skill }
  | { kind: 'inventory'; slot: number }
  | { kind: 'saved'; slot: number };

export const WIDTH = 480;
export const HEIGHT = 270;
export const ZOMBIES_PER_PLAYER = 20;
export const SPAWN_INTERVAL = 75;
export const START_DELAY = 180;
export const ROUND_SECONDS = 240;
export const LETHAL_FALL = 80;
export const SLUDGE_LINE = HEIGHT - 7;
export const BOMB_TICKS = 150;

// Zombie pace. Each action happens once every N ticks (60 ticks a second). Kept slow on purpose,
// so players have time to look between the TV and the phone.
export const WALK_EVERY = 3; // 20 px/s
export const FALL_PX = 1; // per tick: 60 px/s
export const DIG_EVERY = 8;
export const BASH_EVERY = 5;
export const BUILD_EVERY = 15;

/** Sound effects the core can ask for. The shells play assets/audio/sfx/<name>.mp3 if it exists. */
export const SFX_NAMES = [
  'spawn', 'gnag', 'grav', 'bro', 'block', 'fuse', 'crunch', 'brick', 'tick', 'explode', 'splat', 'sludge',
  'saved', 'brain', 'groan', 'count', 'go', 'end', 'join', 'win',
] as const;
export type SfxName = (typeof SFX_NAMES)[number];
const SKILL_SFX: SfxName[] = ['gnag', 'grav', 'bro', 'block', 'fuse'];

/** Phone grid codes. Walking is 'l'/'r' by direction and a lit bomb is '*'. */
const ZOMBIE_CODES: Partial<Record<ZState, string>> = {
  falling: 'f', digging: 'g', bashing: 'n', building: 'b', blocking: 'h',
  exiting: 'S', saved: 'S', splatting: 'X', dead: 'X',
};

export class GameWorld {
  readonly terrain: Terrain;
  readonly layout: LevelLayout;
  readonly players: (PlayerState | null)[] = [null, null, null, null];
  zombies: Zombie[] = [];
  brains: Brain[] = [];
  particles: Particle[] = [];
  texts: FloatText[] = [];
  tick = 0;
  timeLeft = ROUND_SECONDS * 60;
  finished = false;
  events: WorldEvent[] = [];
  /** Sounds requested since the host last collected them. */
  sounds: SfxName[] = [];

  private rng: Rng;
  private nextZombieId = 1;
  private nextBrainTick = 0;

  constructor(seed: number, activeSlots: number[]) {
    this.rng = new Rng(seed ^ 0x5eed5eed);
    const { terrain, layout } = generateLevel(seed, WIDTH, HEIGHT);
    this.terrain = terrain;
    this.layout = layout;

    // Two players get a mirrored pair of crypts, so the duel is fair.
    const order = activeSlots.length === 2 ? (this.rng.below(2) === 0 ? [0, 3] : [1, 2]) : [0, 1, 2, 3];
    this.rng.shuffle(order);
    activeSlots.slice(0, 4).forEach((slot, i) => {
      const c = layout.crypts[order[i]];
      this.players[slot] = {
        slot, crypt: c, cursorX: c.x, cursorY: c.y - 24, selected: Skill.Gnag,
        inventory: [3, 3, 3, 2, 2], spawned: 0, saved: 0, dead: 0, picked: 0, pickTick: -999, usesCursor: false,
      };
    });
  }

  // ---- Player input --------------------------------------------------------------------------

  moveCursor(slot: number, dx: number, dy: number): void {
    const p = this.players[slot];
    if (!p) return;
    p.cursorX = Math.min(WIDTH - 1, Math.max(0, p.cursorX + dx));
    p.cursorY = Math.min(HEIGHT - 1, Math.max(0, p.cursorY + dy));
  }

  setCursor(slot: number, x: number, y: number): void {
    const p = this.players[slot];
    if (!p) return;
    p.cursorX = Math.min(WIDTH - 1, Math.max(0, x));
    p.cursorY = Math.min(HEIGHT - 1, Math.max(0, y));
  }

  select(slot: number, skill: Skill): void {
    const p = this.players[slot];
    if (p) p.selected = skill;
  }

  apply(slot: number): boolean {
    const p = this.players[slot];
    if (this.finished || this.tick < START_DELAY || !p) return false;
    const skill = p.selected;
    return this.assign(p, p.inventory[skill] > 0 ? this.target(slot, skill) : null, skill);
  }

  pick(slot: number, num: number): void {
    const p = this.players[slot];
    if (!p || num < 0 || num >= ZOMBIES_PER_PLAYER) return;
    p.picked = num;
    p.pickTick = this.tick;
  }

  /** Gives the skill to the zombie the player has picked on the phone. */
  useOnPicked(slot: number, skill: Skill): boolean {
    const p = this.players[slot];
    if (this.finished || this.tick < START_DELAY || !p) return false;
    const z = this.zombies.find((z) => z.owner === slot && z.num === p.picked) ?? null;
    p.selected = skill;
    return this.assign(p, z && p.inventory[skill] > 0 && this.canReceive(z, skill) ? z : null, skill);
  }

  /** The player's zombies as one character each, in release order, for the phone's grid. */
  zombieCodes(slot: number): string {
    const p = this.players[slot];
    if (!p) return '';
    const codes = new Array<string>(ZOMBIES_PER_PLAYER).fill('.');
    for (const z of this.zombies) {
      if (z.owner !== slot) continue;
      codes[z.num] = z.bombTimer > 0 && z.isActive ? '*' : ZOMBIE_CODES[z.state] ?? '.';
      if (z.state === 'walking') codes[z.num] = z.dir < 0 ? 'l' : 'r';
    }
    return codes.join('');
  }

  private assign(p: PlayerState, z: Zombie | null, skill: Skill): boolean {
    const slot = p.slot;
    if (!z) {
      this.events.push({ kind: 'missed', slot });
      return false;
    }
    switch (skill) {
      case Skill.Gnag: z.state = 'bashing'; break;
      case Skill.Grav: z.state = 'digging'; break;
      case Skill.Bro: z.state = 'building'; z.bricks = 0; break;
      case Skill.Hjarnlos: z.state = 'blocking'; break;
      case Skill.Bomb: z.bombTimer = BOMB_TICKS; break;
    }
    if (skill !== Skill.Bomb) z.tick = 0;
    p.inventory[skill] -= 1;
    this.sounds.push(SKILL_SFX[skill]);
    this.events.push({ kind: 'assigned', slot }, { kind: 'inventory', slot });
    return true;
  }

  /** The player's own zombie nearest the cursor that can take the given skill. */
  target(slot: number, skill: Skill): Zombie | null {
    const p = this.players[slot];
    if (!p) return null;
    let best: Zombie | null = null;
    let bestD = 14 * 14;
    for (const z of this.zombies) {
      if (z.owner !== slot || !this.canReceive(z, skill)) continue;
      const d = (z.x - p.cursorX) ** 2 + (z.y - 5 - p.cursorY) ** 2;
      if (d < bestD) { bestD = d; best = z; }
    }
    return best;
  }

  private canReceive(z: Zombie, s: Skill): boolean {
    if (!z.isActive) return false;
    const st = z.state;
    switch (s) {
      case Skill.Bomb: return z.bombTimer === 0;
      case Skill.Hjarnlos: return st === 'walking' || st === 'digging' || st === 'bashing' || st === 'building';
      case Skill.Gnag: return st === 'walking' || st === 'digging' || st === 'building';
      case Skill.Grav: return st === 'walking' || st === 'bashing' || st === 'building';
      case Skill.Bro: return st === 'walking' || st === 'digging' || st === 'bashing';
    }
    return false;
  }

  /** Players ordered best first: most saved, then fewest lost. */
  ranking(): number[] {
    return [0, 1, 2, 3]
      .filter((i) => this.players[i])
      .sort((a, b) => {
        const pa = this.players[a]!, pb = this.players[b]!;
        return pa.saved !== pb.saved ? pb.saved - pa.saved : pa.dead - pb.dead;
      });
  }

  remaining(slot: number): number {
    const p = this.players[slot];
    if (!p) return 0;
    return ZOMBIES_PER_PLAYER - p.spawned + this.zombies.filter((z) => z.owner === slot && z.isAlive).length;
  }

  // ---- Simulation ----------------------------------------------------------------------------

  step(): void {
    this.tick++;
    this.updateParticles();
    if (this.tick === 1 || this.tick === 61 || this.tick === 121) this.sounds.push('count');
    if (this.tick === START_DELAY) this.sounds.push('go');
    if (this.tick < START_DELAY || this.finished) return;
    this.timeLeft--;
    const t = this.tick - START_DELAY;

    if (t % SPAWN_INTERVAL === 0) this.spawnWave();
    if (t === 0) {
      this.spawnBrainPair();
      this.spawnBrainPair();
      this.nextBrainTick = 900;
    } else if (t >= this.nextBrainTick) {
      if (this.brains.length < 6) this.spawnBrainPair();
      this.nextBrainTick = t + 900;
    }

    for (const z of this.zombies) if (z.isAlive) this.update(z);
    if (this.tick % 120 === 0) this.zombies = this.zombies.filter((z) => z.isAlive);

    const allSpawned = this.players.every((p) => !p || p.spawned >= ZOMBIES_PER_PLAYER);
    if (this.timeLeft <= 0 || (allSpawned && !this.zombies.some((z) => z.isAlive))) {
      this.finished = true;
      this.sounds.push('end');
    } else if (t % 420 === 210 && ((t / 420) | 0) % 3 !== 1 && this.zombies.some((z) => z.isActive)) {
      this.sounds.push('groan');
    }
  }

  private spawnWave(): void {
    if (this.players.some((p) => p && p.spawned === 0)) this.sounds.push('spawn');
    for (const p of this.players) {
      if (!p || p.spawned >= ZOMBIES_PER_PLAYER) continue;
      const dir = p.crypt.x < WIDTH / 2 ? 1 : -1;
      const z = new Zombie(this.nextZombieId++, p.slot, p.crypt.x, p.crypt.y, dir);
      z.num = p.spawned;
      this.zombies.push(z);
      p.spawned++;
    }
  }

  private update(z: Zombie): void {
    z.anim++;
    if (z.state === 'exiting') z.bombTimer = 0;
    if (z.bombTimer > 0 && z.isActive) {
      if (z.bombTimer <= 1) {
        z.bombTimer = 0;
        this.explode(z);
        return;
      }
      z.bombTimer--;
      if (z.bombTimer % 50 === 0) this.sounds.push('tick');
    }

    const T = this.terrain;
    switch (z.state) {
      case 'walking':
        this.unstick(z);
        if (!T.isSolid(z.x, z.y + 1)) { this.startFall(z); break; }
        if (z.anim % WALK_EVERY === 0) this.walkStep(z);
        if (z.state === 'walking') {
          this.checkExit(z);
          this.checkBrains(z);
        }
        break;
      case 'falling': this.fallStep(z); break;
      case 'digging': this.digStep(z); break;
      case 'bashing':
        this.bashStep(z);
        if (z.state === 'bashing') this.checkBrains(z);
        break;
      case 'building': this.buildStep(z); break;
      case 'blocking':
        this.unstick(z);
        if (!T.isSolid(z.x, z.y + 1)) this.startFall(z);
        break;
      case 'exiting':
        if (++z.tick >= 24) {
          z.state = 'saved';
          this.players[z.owner]!.saved++;
          this.sounds.push('saved');
          this.texts.push({ x: z.x, y: z.y - 14, text: '+1', color: PlayerColors.main[z.owner], life: 40 });
          this.events.push({ kind: 'saved', slot: z.owner });
        }
        break;
      case 'splatting':
        if (++z.tick >= 30) z.state = 'dead';
        break;
    }

    if (z.isActive && z.y >= SLUDGE_LINE) {
      this.kill(z, false);
      this.sounds.push('sludge');
      this.burst(z.x, SLUDGE_LINE, [rgb(120, 220, 80), rgb(60, 160, 40)], 10, 1.2);
    }
  }

  /** Pushes a zombie up if terrain appeared at its feet (e.g. someone built a bridge through it). */
  private unstick(z: Zombie): void {
    for (let n = 0; n < 8 && this.terrain.isSolid(z.x, z.y); n++) z.y--;
  }

  private startFall(z: Zombie): void {
    z.state = 'falling';
    z.fall = 0;
  }

  private walkStep(z: Zombie): void {
    const T = this.terrain;
    const nx = z.x + z.dir;
    if (this.blockerAhead(z, nx)) { z.dir = -z.dir; return; }
    if (T.isSolid(nx, z.y)) {
      // Climb small steps, turn at walls.
      let up = 1;
      while (up <= 4 && T.isSolid(nx, z.y - up)) up++;
      if (up > 4) { z.dir = -z.dir; return; }
      z.x = nx;
      z.y -= up;
    } else {
      z.x = nx;
      let down = 0;
      while (down <= 3 && !T.isSolid(z.x, z.y + 1 + down)) down++;
      if (down <= 3) z.y += down;
      else this.startFall(z);
    }
  }

  private blockerAhead(z: Zombie, nx: number): boolean {
    for (const b of this.zombies) {
      if (b.state !== 'blocking' || b === z) continue;
      const dNew = Math.abs(b.x - nx), dOld = Math.abs(b.x - z.x);
      if (Math.abs(b.y - z.y) <= 6 && dNew <= 3 && dNew < dOld) return true;
    }
    return false;
  }

  private fallStep(z: Zombie): void {
    for (let k = 0; k < FALL_PX; k++) {
      if (this.terrain.isSolid(z.x, z.y + 1)) {
        if (z.fall > LETHAL_FALL) this.kill(z, true);
        else z.state = 'walking';
        z.fall = 0;
        return;
      }
      z.y++;
      z.fall++;
      if (z.y >= SLUDGE_LINE) return;
    }
  }

  private digStep(z: Zombie): void {
    const T = this.terrain;
    if (++z.tick % DIG_EVERY !== 0) return;
    const row = z.y + 1;
    if (T.isStone(z.x, row)) { z.state = 'walking'; return; }
    let any = false;
    for (let dx = -3; dx <= 3; dx++) if (T.inBounds(z.x + dx, row) && T.isSolid(z.x + dx, row)) any = true;
    if (!any) { this.startFall(z); return; }
    const removed: Pixel[] = [];
    for (let dx = -3; dx <= 3; dx++) {
      const c = T.clear(z.x + dx, row);
      if (c >= 0) removed.push(c);
    }
    z.y++;
    if (removed.length && z.tick % (DIG_EVERY * 3) === 0) this.sounds.push('crunch');
    if (removed.length && this.rng.below(2) === 0) this.burst(z.x, z.y, removed, 2, 0.8);
  }

  private bashStep(z: Zombie): void {
    const T = this.terrain;
    z.tick++;
    if (!T.isSolid(z.x, z.y + 1)) { this.startFall(z); return; }
    if (z.tick % BASH_EVERY !== 0) return;
    if (!T.inBounds(z.x + z.dir * 4, z.y)) { z.state = 'walking'; return; }
    for (let h = 1; h <= 7; h++) {
      if (T.isStone(z.x + z.dir * 3, z.y - h)) { z.state = 'walking'; return; }
    }
    let more = false;
    outer: for (let d = 1; d <= 10; d++) {
      for (let h = 0; h <= 8; h++) {
        const xx = z.x + z.dir * d;
        if (T.inBounds(xx, z.y - h) && T.isSolid(xx, z.y - h)) { more = true; break outer; }
      }
    }
    if (!more) { z.state = 'walking'; return; }
    const removed: Pixel[] = [];
    for (let d = 1; d <= 3; d++) {
      for (let h = 0; h <= 8; h++) {
        const c = T.clear(z.x + z.dir * d, z.y - h);
        if (c >= 0) removed.push(c);
      }
    }
    z.x += z.dir;
    if (removed.length && z.tick % (BASH_EVERY * 4) === 0) this.sounds.push('crunch');
    if (removed.length && this.rng.below(3) === 0) this.burst(z.x + z.dir * 3, z.y - 4, removed, 2, 0.8);
  }

  private buildStep(z: Zombie): void {
    const T = this.terrain;
    if (++z.tick % BUILD_EVERY !== 0) return;
    const c = z.bricks % 2 === 0 ? rgb(214, 200, 168) : rgb(184, 168, 136);
    for (let i = 0; i < 6; i++) T.setBridge(z.x + z.dir * i, z.y, c);
    z.bricks++;
    this.sounds.push('brick');
    const nx = z.x + z.dir * 2, ny = z.y - 1;
    let blocked = !T.inBounds(nx, ny);
    for (let h = 0; h <= 7 && !blocked; h++) if (T.isSolid(nx, ny - h)) blocked = true;
    if (blocked) {
      z.state = 'walking';
      z.dir = -z.dir;
      return;
    }
    z.x = nx;
    z.y = ny;
    if (z.bricks >= 12) z.state = 'walking';
  }

  private checkExit(z: Zombie): void {
    const e = this.layout.exit;
    if (Math.abs(z.x - e.x) <= 3 && Math.abs(z.y - e.y) <= 4) {
      z.state = 'exiting';
      z.tick = 0;
      z.bombTimer = 0;
    }
  }

  private checkBrains(z: Zombie): void {
    for (let i = this.brains.length - 1; i >= 0; i--) {
      const b = this.brains[i];
      if (Math.abs(b.x - z.x) > 4 || Math.abs(b.y - (z.y - 3)) > 6) continue;
      this.brains.splice(i, 1);
      const skill = this.randomSkill();
      this.players[z.owner]!.inventory[skill]++;
      this.sounds.push('brain');
      this.texts.push({ x: b.x, y: b.y - 8, text: '+' + SKILL_TITLES[skill], color: PlayerColors.main[z.owner], life: 70 });
      this.burst(b.x, b.y, [rgb(240, 140, 170), rgb(255, 220, 230)], 8, 1.0);
      this.events.push({ kind: 'brain', slot: z.owner, skill }, { kind: 'inventory', slot: z.owner });
    }
  }

  private randomSkill(): Skill {
    const weights = [3, 3, 3, 2, 2];
    let r = this.rng.below(13);
    for (let i = 0; i < weights.length; i++) {
      if (r < weights[i]) return i as Skill;
      r -= weights[i];
    }
    return Skill.Gnag;
  }

  private explode(z: Zombie): void {
    const cx = z.x, cy = z.y - 4;
    const removed = this.terrain.clearCircle(cx, cy, 10);
    if (removed.length) {
      this.burst(cx, cy, removed.filter((_, i) => i % 5 === 0), Math.min(40, ((removed.length / 3) | 0) + 6), 2.2);
    }
    this.burst(cx, cy, [rgb(255, 240, 120), rgb(255, 160, 60), rgb(160, 220, 80)], 24, 2.6);
    for (const o of this.zombies) {
      if (!o.isActive) continue;
      if ((o.x - cx) ** 2 + (o.y - 4 - cy) ** 2 <= 12 * 12) this.kill(o, false);
    }
    this.kill(z, false);
    this.sounds.push('explode');
    this.texts.push({ x: cx, y: cy - 8, text: 'PANG!', color: rgb(255, 230, 100), life: 40 });
  }

  private kill(z: Zombie, splat: boolean): void {
    if (!z.isActive) return;
    this.players[z.owner]!.dead++;
    z.bombTimer = 0;
    if (splat) {
      this.sounds.push('splat');
      z.state = 'splatting';
      z.tick = 0;
    } else {
      z.state = 'dead';
    }
    this.burst(z.x, z.y - 4, [rgb(126, 176, 96), rgb(92, 136, 70), PlayerColors.main[z.owner], rgb(150, 24, 24)],
      splat ? 6 : 10, 1.4);
  }

  // ---- Brains --------------------------------------------------------------------------------

  private spawnBrainPair(): void {
    for (let attempt = 0; attempt < 20; attempt++) {
      const x = 20 + this.rng.below(WIDTH / 2 - 40);
      const surfaces = this.surfaceYs(x);
      if (!surfaces.length) continue;
      const y = surfaces[this.rng.below(surfaces.length)];
      this.brains.push({ x, y: y - 3, phase: this.rng.below(60) });
      const mx = WIDTH - 1 - x;
      const mirrored = this.surfaceYs(mx);
      if (mirrored.includes(y)) this.brains.push({ x: mx, y: y - 3, phase: this.rng.below(60) });
      else if (mirrored.length) this.brains.push({ x: mx, y: mirrored[this.rng.below(mirrored.length)] - 3, phase: this.rng.below(60) });
      return;
    }
  }

  /** Every y in this column where there is open ground with headroom. */
  private surfaceYs(x: number): number[] {
    const T = this.terrain;
    const out: number[] = [];
    for (let y = 30; y < SLUDGE_LINE - 4; y++) {
      if (T.isSolid(x, y) || !T.isSolid(x, y + 1)) continue;
      let clear = true;
      for (let h = 1; h <= 8; h++) if (T.isSolid(x, y - h)) clear = false;
      if (clear) out.push(y);
    }
    return out;
  }

  // ---- Effects -------------------------------------------------------------------------------

  private burst(x: number, y: number, colors: Pixel[], count: number, speed: number): void {
    if (!colors.length || this.particles.length >= 800) return;
    for (let k = 0; k < count; k++) {
      const a = this.rng.unit() * 2 * Math.PI;
      const s = speed * (0.4 + this.rng.unit());
      this.particles.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 1, color: colors[k % colors.length], life: 25 + this.rng.below(30),
      });
    }
  }

  private updateParticles(): void {
    for (const p of this.particles) {
      p.vy += 0.12;
      p.x += p.vx;
      p.y += p.vy;
      p.life--;
    }
    this.particles = this.particles.filter((p) => p.life > 0 && p.y <= HEIGHT);
    for (const t of this.texts) {
      t.y -= 0.25;
      t.life--;
    }
    this.texts = this.texts.filter((t) => t.life > 0);
  }
}
