// The simulation for one round. Runs at a fixed 60 ticks per second.
import { PlayerColors, rgb, scaled, type Pixel } from './gfx';
import { generateLevel, Rng, type GridPoint, type LevelLayout, type Terrain } from './level';

export const enum Skill {
  Gnag = 0, // tunnels sideways
  Grav = 1, // digs straight down
  Bro = 2, // builds a rising bridge out of its own arms
  Hjarnlos = 3, // stands still and turns everyone around
  Bomb = 4, // explodes after a countdown
  Klattra = 5, // from now on climbs walls instead of turning (keeps the ability)
  Svepning = 6, // from now on floats down on its burial shroud and survives any fall
  Hacka = 7, // hacks a sloping tunnel forwards and down
}
export const SKILL_TITLES = ['GNAGARE', 'GRÄVARE', 'ARMBRO', 'HJÄRNLÖS', 'STINKBOMB', 'KLÄTTRARE', 'SVEPNING', 'HACKARE'];
export const SKILL_COUNT = 8;
const START_INVENTORY = [4, 4, 4, 3, 2, 3, 3, 3];
const BRAIN_WEIGHTS = [3, 3, 3, 2, 2, 2, 2, 2];

export type ZState =
  | 'walking' | 'falling' | 'digging' | 'bashing' | 'building' | 'blocking' | 'climbing' | 'mining'
  | 'exiting' | 'splatting' | 'dead' | 'saved';

export class Zombie {
  state: ZState = 'walking';
  fall = 0;
  tick = 0;
  anim = 0;
  bricks = 0;
  bombTimer = 0; // 0 = no bomb
  /** Lasting abilities, given once. */
  climber = false;
  floater = false;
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
  /** Gave up this round: the zombies went off as stink bombs. */
  quit: boolean;
}

export interface Brain { x: number; y: number; phase: number }
export interface Particle { x: number; y: number; vx: number; vy: number; color: Pixel; life: number }
export interface FloatText { x: number; y: number; text: string; color: Pixel; life: number; size?: number; rise?: number }

export type WorldEvent =
  | { kind: 'assigned'; slot: number }
  | { kind: 'missed'; slot: number }
  | { kind: 'brain'; slot: number; skill: Skill }
  | { kind: 'inventory'; slot: number }
  | { kind: 'saved'; slot: number };

export const WIDTH = 960;
export const HEIGHT = 540;
export const ZOMBIES_PER_PLAYER = 20;
export const SPAWN_INTERVAL = 75;
export const START_DELAY = 180;
export const ROUND_SECONDS = 240;
export const LETHAL_FALL = 160;
export const SLUDGE_LINE = HEIGHT - 14;
export const BOMB_TICKS = 150;

// Zombie pace (60 ticks a second). Kept slow on purpose, so players have time to look between the
// TV and the phone. Zombies are 12x20 pixels on the 960x540 screen.
export const WALK_SKIP = 3; // a walking zombie steps 1 px on every tick except every 3rd: 40 px/s
export const FALL_PX = 2; // per tick: 120 px/s
export const DIG_EVERY = 4; // one row down every 4 ticks
export const BASH_EVERY = 3; // one column forward every 3 ticks
export const BUILD_EVERY = 15; // one brick (12x2 px) every 15 ticks
// How far one skill reaches before the zombie walks on again; give it once more to keep going.
export const DIG_MAX = 32; // px down
export const BASH_MAX = 60; // px sideways
export const CLIMB_EVERY = 2; // 30 px/s up a wall
export const MINE_EVERY = 6; // one column forward, and every other one a row down
export const MINE_MAX = 48; // columns
const FLOAT_AFTER = 24; // a floater falls freely this far before the shroud opens

/** Sound effects the core can ask for. The shells play assets/audio/sfx/<name>.mp3 if it exists. */
export const SFX_NAMES = [
  'spawn', 'gnag', 'grav', 'bro', 'block', 'fuse', 'crunch', 'brick', 'tick', 'explode', 'splat', 'sludge',
  'saved', 'brain', 'groan', 'count', 'go', 'end', 'join', 'win', 'klatt', 'svep', 'hack', 'bye',
] as const;
export type SfxName = (typeof SFX_NAMES)[number];
const SKILL_SFX: SfxName[] = ['gnag', 'grav', 'bro', 'block', 'fuse', 'klatt', 'svep', 'hack'];

/** Phone grid codes. Walking is 'l'/'r' by direction and a lit bomb is '*'. */
const ZOMBIE_CODES: Partial<Record<ZState, string>> = {
  falling: 'f', digging: 'g', bashing: 'n', building: 'b', blocking: 'h', climbing: 'k', mining: 'm',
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
        slot, crypt: c, cursorX: c.x, cursorY: c.y - 48, selected: Skill.Gnag,
        inventory: START_INVENTORY.slice(), spawned: 0, saved: 0, dead: 0, picked: 0, pickTick: -999,
        usesCursor: false, quit: false,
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
    if (this.finished || this.tick < START_DELAY || !p || p.quit) return false;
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
    if (this.finished || this.tick < START_DELAY || !p || p.quit) return false;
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

  /** The lasting abilities of the player's zombies, one digit each: 1 climber + 2 floater. */
  zombieFlags(slot: number): string {
    const flags = new Array<number>(ZOMBIES_PER_PLAYER).fill(0);
    for (const z of this.zombies) if (z.owner === slot) flags[z.num] = (z.climber ? 1 : 0) + (z.floater ? 2 : 0);
    return flags.join('');
  }

  /**
   * The player gives up: a "BYE BYE!" over the crypt, every zombie still out goes off as a stink
   * bomb, one after the other, and those not yet released count as lost.
   */
  quit(slot: number): void {
    const p = this.players[slot];
    if (!p || p.quit || this.finished) return;
    p.quit = true;
    p.dead += ZOMBIES_PER_PLAYER - p.spawned;
    p.spawned = ZOMBIES_PER_PLAYER;
    let k = 0;
    for (const z of this.zombies) {
      if (z.owner !== slot || !z.isActive) continue;
      const t = 60 + k++ * 12;
      z.bombTimer = z.bombTimer > 0 ? Math.min(z.bombTimer, t) : t;
    }
    this.texts.push({ x: p.crypt.x, y: p.crypt.y - 50, text: 'BYE BYE!', color: PlayerColors.main[slot], life: 180, size: 3, rise: 0 });
    this.sounds.push('bye');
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
      case Skill.Klattra: z.climber = true; break;
      case Skill.Svepning: z.floater = true; break;
      case Skill.Hacka: z.state = 'mining'; break;
    }
    if (skill !== Skill.Bomb && skill !== Skill.Klattra && skill !== Skill.Svepning) z.tick = 0;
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
    let bestD = 28 * 28;
    for (const z of this.zombies) {
      if (z.owner !== slot || !this.canReceive(z, skill)) continue;
      const d = (z.x - p.cursorX) ** 2 + (z.y - 10 - p.cursorY) ** 2;
      if (d < bestD) { bestD = d; best = z; }
    }
    return best;
  }

  private canReceive(z: Zombie, s: Skill): boolean {
    if (!z.isActive) return false;
    const st = z.state;
    switch (s) {
      case Skill.Bomb: return z.bombTimer === 0;
      case Skill.Hjarnlos: return st === 'walking' || st === 'digging' || st === 'bashing' || st === 'building' || st === 'mining';
      case Skill.Gnag: return st === 'walking' || st === 'digging' || st === 'building' || st === 'mining';
      case Skill.Grav: return st === 'walking' || st === 'bashing' || st === 'building' || st === 'mining';
      case Skill.Bro: return st === 'walking' || st === 'digging' || st === 'bashing' || st === 'mining';
      case Skill.Hacka: return st === 'walking' || st === 'digging' || st === 'bashing' || st === 'building';
      case Skill.Klattra: return !z.climber && st !== 'blocking';
      case Skill.Svepning: return !z.floater && st !== 'blocking';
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
        if (z.anim % WALK_SKIP !== 0) this.walkStep(z);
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
      case 'climbing': this.climbStep(z); break;
      case 'mining':
        this.mineStep(z);
        if (z.state === 'mining') this.checkBrains(z);
        break;
      case 'blocking':
        this.unstick(z);
        if (!T.isSolid(z.x, z.y + 1)) this.startFall(z);
        break;
      case 'exiting':
        if (++z.tick >= 24) {
          z.state = 'saved';
          this.players[z.owner]!.saved++;
          this.sounds.push('saved');
          this.texts.push({ x: z.x, y: z.y - 28, text: '+1', color: PlayerColors.main[z.owner], life: 40 });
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
      this.burst(z.x, SLUDGE_LINE, [rgb(120, 220, 80), rgb(60, 160, 40), rgb(170, 245, 120)], 20, 2.4);
    }
  }

  /** Pushes a zombie up if terrain appeared at its feet (e.g. someone built a bridge through it). */
  private unstick(z: Zombie): void {
    for (let n = 0; n < 16 && this.terrain.isSolid(z.x, z.y); n++) z.y--;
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
      while (up <= 8 && T.isSolid(nx, z.y - up)) up++;
      if (up > 8) {
        if (z.climber && T.inBounds(nx, z.y)) {
          z.state = 'climbing';
          z.tick = 0;
        } else z.dir = -z.dir;
        return;
      }
      z.x = nx;
      z.y -= up;
    } else {
      z.x = nx;
      let down = 0;
      while (down <= 6 && !T.isSolid(z.x, z.y + 1 + down)) down++;
      if (down <= 6) z.y += down;
      else this.startFall(z);
    }
  }

  private blockerAhead(z: Zombie, nx: number): boolean {
    for (const b of this.zombies) {
      if (b.state !== 'blocking' || b === z) continue;
      const dNew = Math.abs(b.x - nx), dOld = Math.abs(b.x - z.x);
      if (Math.abs(b.y - z.y) <= 12 && dNew <= 6 && dNew < dOld) return true;
    }
    return false;
  }

  private fallStep(z: Zombie): void {
    // With the shroud open: 1 px every other tick.
    const floating = z.floater && z.fall >= FLOAT_AFTER;
    if (floating && z.anim % 2 === 0) return;
    for (let k = 0; k < (floating ? 1 : FALL_PX); k++) {
      if (this.terrain.isSolid(z.x, z.y + 1)) {
        if (z.fall > LETHAL_FALL && !z.floater) this.kill(z, true);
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
    for (let dx = -6; dx <= 6; dx++) if (T.inBounds(z.x + dx, row) && T.isSolid(z.x + dx, row)) any = true;
    if (!any) { this.startFall(z); return; }
    const removed: Pixel[] = [];
    for (let dx = -6; dx <= 6; dx++) {
      const c = T.clear(z.x + dx, row);
      if (c >= 0) removed.push(c);
    }
    z.y++;
    if (z.tick / DIG_EVERY >= DIG_MAX) z.state = 'walking';
    if (removed.length && z.tick % (DIG_EVERY * 6) === 0) this.sounds.push('crunch');
    if (removed.length && this.rng.below(2) === 0) this.burst(z.x, z.y, removed, 2, 1.6);
  }

  private bashStep(z: Zombie): void {
    const T = this.terrain;
    z.tick++;
    if (!T.isSolid(z.x, z.y + 1)) { this.startFall(z); return; }
    if (z.tick % BASH_EVERY !== 0) return;
    if (!T.inBounds(z.x + z.dir * 8, z.y)) { z.state = 'walking'; return; }
    for (let h = 1; h <= 14; h++) {
      if (T.isStone(z.x + z.dir * 6, z.y - h)) { z.state = 'walking'; return; }
    }
    let more = false;
    outer: for (let d = 1; d <= 20; d++) {
      for (let h = 0; h <= 17; h++) {
        const xx = z.x + z.dir * d;
        if (T.inBounds(xx, z.y - h) && T.isSolid(xx, z.y - h)) { more = true; break outer; }
      }
    }
    if (!more) { z.state = 'walking'; return; }
    const removed: Pixel[] = [];
    for (let d = 1; d <= 6; d++) {
      for (let h = 0; h <= 17; h++) {
        const c = T.clear(z.x + z.dir * d, z.y - h);
        if (c >= 0) removed.push(c);
      }
    }
    z.x += z.dir;
    if (z.tick / BASH_EVERY >= BASH_MAX) z.state = 'walking';
    if (removed.length && z.tick % (BASH_EVERY * 8) === 0) this.sounds.push('crunch');
    if (removed.length && this.rng.below(3) === 0) this.burst(z.x + z.dir * 6, z.y - 8, removed, 2, 1.6);
  }

  private buildStep(z: Zombie): void {
    const T = this.terrain;
    if (++z.tick % BUILD_EVERY !== 0) return;
    const c = z.bricks % 2 === 0 ? rgb(214, 200, 168) : rgb(184, 168, 136);
    for (let i = 0; i < 12; i++) {
      T.setBridge(z.x + z.dir * i, z.y, c);
      T.setBridge(z.x + z.dir * i, z.y - 1, i === 0 || i === 11 ? scaled(c, 0.8) : c);
    }
    z.bricks++;
    this.sounds.push('brick');
    const nx = z.x + z.dir * 4, ny = z.y - 2;
    let blocked = !T.inBounds(nx, ny);
    for (let h = 0; h <= 15 && !blocked; h++) if (T.isSolid(nx, ny - h)) blocked = true;
    if (blocked) {
      z.state = 'walking';
      z.dir = -z.dir;
      return;
    }
    z.x = nx;
    z.y = ny;
    if (z.bricks >= 12) z.state = 'walking';
  }

  private climbStep(z: Zombie): void {
    const T = this.terrain;
    if (++z.tick % CLIMB_EVERY !== 0) return;
    // A ceiling overhead or the top of the screen: let go and fall back.
    if (z.y < 24 || T.isSolid(z.x, z.y - 20)) {
      z.dir = -z.dir;
      this.startFall(z);
      return;
    }
    if (T.isSolid(z.x + z.dir, z.y)) z.y--;
    else {
      z.x += z.dir; // over the edge and onto the top
      z.state = 'walking';
    }
  }

  private mineStep(z: Zombie): void {
    const T = this.terrain;
    z.tick++;
    if (!T.isSolid(z.x, z.y + 1)) { this.startFall(z); return; }
    if (z.tick % MINE_EVERY !== 0) return;
    const step = z.tick / MINE_EVERY;
    const down = step % 2 === 0;
    if (!T.inBounds(z.x + z.dir * 8, z.y)) { z.state = 'walking'; return; }
    for (let d = 1; d <= 6; d++) {
      for (let h = down ? -1 : 0; h <= 17; h++) {
        if (T.isStone(z.x + z.dir * d, z.y - h)) { z.state = 'walking'; return; }
      }
    }
    const removed: Pixel[] = [];
    for (let d = 1; d <= 6; d++) {
      for (let h = down ? -1 : 0; h <= 17; h++) {
        const c = T.clear(z.x + z.dir * d, z.y - h);
        if (c >= 0) removed.push(c);
      }
    }
    z.x += z.dir;
    if (down) z.y++;
    if (step >= MINE_MAX) z.state = 'walking';
    if (removed.length && step % 4 === 0) this.sounds.push('crunch');
    if (removed.length && this.rng.below(3) === 0) this.burst(z.x + z.dir * 6, z.y - 4, removed, 2, 1.6);
  }

  private checkExit(z: Zombie): void {
    const e = this.layout.exit;
    if (Math.abs(z.x - e.x) <= 6 && Math.abs(z.y - e.y) <= 8) {
      z.state = 'exiting';
      z.tick = 0;
      z.bombTimer = 0;
    }
  }

  private checkBrains(z: Zombie): void {
    for (let i = this.brains.length - 1; i >= 0; i--) {
      const b = this.brains[i];
      if (Math.abs(b.x - z.x) > 8 || Math.abs(b.y - (z.y - 6)) > 12) continue;
      this.brains.splice(i, 1);
      const skill = this.randomSkill();
      this.players[z.owner]!.inventory[skill]++;
      this.sounds.push('brain');
      this.texts.push({ x: b.x, y: b.y - 16, text: '+' + SKILL_TITLES[skill], color: PlayerColors.main[z.owner], life: 70 });
      this.burst(b.x, b.y, [rgb(240, 140, 170), rgb(255, 220, 230)], 16, 2.0);
      this.events.push({ kind: 'brain', slot: z.owner, skill }, { kind: 'inventory', slot: z.owner });
    }
  }

  private randomSkill(): Skill {
    let r = this.rng.below(BRAIN_WEIGHTS.reduce((a, b) => a + b, 0));
    for (let i = 0; i < BRAIN_WEIGHTS.length; i++) {
      if (r < BRAIN_WEIGHTS[i]) return i as Skill;
      r -= BRAIN_WEIGHTS[i];
    }
    return Skill.Gnag;
  }

  private explode(z: Zombie): void {
    const cx = z.x, cy = z.y - 8;
    const removed = this.terrain.clearCircle(cx, cy, 20);
    if (removed.length) {
      this.burst(cx, cy, removed.filter((_, i) => i % 10 === 0), Math.min(80, ((removed.length / 6) | 0) + 12), 4.4);
    }
    this.burst(cx, cy, [rgb(255, 240, 120), rgb(255, 160, 60), rgb(160, 220, 80)], 48, 5.2);
    for (const o of this.zombies) {
      if (!o.isActive) continue;
      if ((o.x - cx) ** 2 + (o.y - 8 - cy) ** 2 > 24 * 24) continue;
      // Another lit stink bomb in the blast goes off a moment later: a chain reaction.
      if (o.bombTimer > 0) o.bombTimer = Math.min(o.bombTimer, 8);
      else this.kill(o, false);
    }
    this.kill(z, false);
    this.sounds.push('explode');
    this.texts.push({ x: cx, y: cy - 16, text: 'PANG!', color: rgb(255, 230, 100), life: 40 });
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
    this.burst(z.x, z.y - 8, [rgb(126, 176, 96), rgb(92, 136, 70), PlayerColors.main[z.owner], rgb(150, 24, 24)],
      splat ? 12 : 20, 2.8);
  }

  // ---- Brains --------------------------------------------------------------------------------

  private spawnBrainPair(): void {
    for (let attempt = 0; attempt < 20; attempt++) {
      const x = 40 + this.rng.below(WIDTH / 2 - 80);
      const surfaces = this.surfaceYs(x);
      if (!surfaces.length) continue;
      const y = surfaces[this.rng.below(surfaces.length)];
      this.brains.push({ x, y: y - 6, phase: this.rng.below(60) });
      const mx = WIDTH - 1 - x;
      const mirrored = this.surfaceYs(mx);
      if (mirrored.includes(y)) this.brains.push({ x: mx, y: y - 6, phase: this.rng.below(60) });
      else if (mirrored.length) this.brains.push({ x: mx, y: mirrored[this.rng.below(mirrored.length)] - 6, phase: this.rng.below(60) });
      return;
    }
  }

  /** Every y in this column where there is open ground with headroom. */
  private surfaceYs(x: number): number[] {
    const T = this.terrain;
    const out: number[] = [];
    for (let y = 60; y < SLUDGE_LINE - 8; y++) {
      if (T.isSolid(x, y) || !T.isSolid(x, y + 1)) continue;
      let clear = true;
      for (let h = 1; h <= 16; h++) if (T.isSolid(x, y - h)) clear = false;
      if (clear) out.push(y);
    }
    return out;
  }

  // ---- Effects -------------------------------------------------------------------------------

  private burst(x: number, y: number, colors: Pixel[], count: number, speed: number): void {
    if (!colors.length || this.particles.length >= 1600) return;
    for (let k = 0; k < count; k++) {
      const a = this.rng.unit() * 2 * Math.PI;
      const s = speed * (0.4 + this.rng.unit());
      this.particles.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2, color: colors[k % colors.length], life: 25 + this.rng.below(30),
      });
    }
  }

  private updateParticles(): void {
    for (const p of this.particles) {
      p.vy += 0.24;
      p.x += p.vx;
      p.y += p.vy;
      p.life--;
    }
    this.particles = this.particles.filter((p) => p.life > 0 && p.y <= HEIGHT);
    for (const t of this.texts) {
      t.y -= t.rise ?? 0.5;
      t.life--;
    }
    this.texts = this.texts.filter((t) => t.life > 0);
  }
}
