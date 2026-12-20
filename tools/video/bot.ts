// A computer player for the product video: plays all four slots well enough to make a lively round.
import { Rng } from '../../core/level';
import { GameWorld, Skill, WIDTH, type Zombie } from '../../core/world';

export class Bot {
  private rng: Rng;
  constructor(seed: number, readonly slots: number[] = [0, 1, 2, 3], readonly skip: Set<number> = new Set()) {
    this.rng = new Rng(seed * 7 + 1);
  }

  /** Call before each world.step(). */
  act(w: GameWorld): void {
    if (w.tick % 12 !== 0) return;
    for (const s of this.slots) {
      if (this.skip.has(s)) continue;
      const p = w.players[s];
      if (!p || p.quit) continue;
      for (let k = 0; k < p.inventory.length; k++) p.inventory[k] = Math.max(p.inventory[k], 2); // a bot never runs dry
      const mine = w.zombies.filter((z) => z.owner === s && z.isActive);
      if (!mine.length) continue;
      const z = mine[this.rng.below(mine.length)];
      const skill = this.choose(w, z, p.crypt.x, p.crypt.y);
      if (skill === null) continue;
      p.picked = z.num;
      w.useOnPicked(s, skill);
    }
  }

  private choose(w: GameWorld, z: Zombie, cx: number, cy: number): Skill | null {
    const r = this.rng.unit();
    const onPlatform = Math.abs(z.x - cx) <= 46 && z.y <= cy + 1;
    if (z.state !== 'walking') return null;
    if (onPlatform) {
      if (!z.climber && r < 0.55) return Skill.Klattra;
      if (r < 0.75) return Skill.Gnag;
      if (r < 0.9) return Skill.Grav;
      return null;
    }
    if (!z.floater && r < 0.55) return Skill.Svepning;
    // Head for the factory: dig when above it, otherwise tunnel, mine or bridge towards the middle.
    const towardsMiddle = (z.x < WIDTH / 2) === (z.dir > 0);
    if (Math.abs(z.x - w.layout.exit.x) < 50 && z.y < w.layout.exit.y - 20 && r < 0.8) return Skill.Grav;
    if (r < 0.62) return towardsMiddle ? Skill.Hacka : null;
    if (r < 0.68) return towardsMiddle ? Skill.Bro : null;
    if (r < 0.72) return towardsMiddle ? Skill.Gnag : null;
    return null;
  }
}
