// The game host: players, phases (lobby → round → results) and the link between phone messages
// and the simulation. The shell (web page or Apple TV app) feeds it network messages and ticks,
// and shows the pixels it renders. It never touches the network itself: outgoing messages are
// queued and collected by the shell with drainOutbox().
import { Framebuffer, NAME_CHARACTERS, PlayerColors } from './gfx';
import { Renderer, type Platform, type QRMatrix } from './renderer';
import { GameWorld, HEIGHT, SFX_NAMES, SKILL_COUNT, WIDTH, type SfxName, type Skill } from './world';

/** Music tracks the shells play from assets/audio/music/<name>.mp3, looping. */
export /** The splash screen with the logo after launch (4 seconds). */
const SPLASH_FRAMES = 240;
const MUSIC_NAMES = ['lobby', 'game'] as const;

type Phase = 'lobby' | 'playing' | 'results';

interface Slot {
  name: string;
  pid: string;
  connId: number | null;
  isLocal: boolean;
}

export class Host {
  /** Size of the image render() returns. */
  readonly width = WIDTH;
  readonly height = HEIGHT;
  /** The game's own coordinates (mouse positions for the local player). */
  readonly logicalWidth = WIDTH;
  readonly logicalHeight = HEIGHT;
  phase: Phase = 'lobby';
  private slots: (Slot | null)[] = [null, null, null, null];
  private world: GameWorld | null = null;
  private roundNames: (string | null)[] = [null, null, null, null];
  private readonly fb = new Framebuffer(WIDTH, HEIGHT);
  private readonly renderer = new Renderer(this.fb);
  private qr: QRMatrix | null = null;
  private url = '';
  private networkError: string | null = null;
  private frame = 0;
  private outbox: [number, string][] = [];
  private sounds: SfxName[] = [];
  private lastGrid = ['', '', '', ''];
  private audioLocked = false;
  /** Frames of the splash screen shown so far. */
  private splash = 0;

  constructor(readonly platform: Platform) {}

  // ---- Shell API -----------------------------------------------------------------------------

  /** The address phones should open, and its QR code as a string of '0'/'1', row by row. */
  setJoinInfo(url: string, qrSize: number, qrBits: string): void {
    this.url = url;
    const bits = new Uint8Array(qrSize * qrSize);
    for (let i = 0; i < bits.length; i++) bits[i] = qrBits.charCodeAt(i) === 49 ? 1 : 0;
    this.qr = qrSize > 0 ? { size: qrSize, bits } : null;
  }

  setNetworkError(message: string | null): void {
    this.networkError = message || null;
  }

  /** Runs n fixed 60 Hz steps. */
  advance(n: number): void {
    for (let i = 0; i < n; i++) this.tick();
  }

  /** Draws the current screen; returns RGBA bytes (width × height × 4). */
  render(): Uint8Array {
    if (this.phase === 'lobby' && this.splash < SPLASH_FRAMES) {
      this.renderer.drawSplash(this.splash);
    } else if (this.phase === 'lobby') {
      const host = this.hostSlot();
      const infos = this.slots.map((s, i) => (s ? { name: s.name, isHost: host === i } : null));
      this.renderer.drawLobby(infos, this.qr, this.url, this.networkError, this.frame, this.platform, this.audioLocked);
    } else if (this.world && this.phase === 'playing') {
      this.renderer.drawWorld(this.world, this.roundNames);
    } else if (this.world) {
      this.renderer.drawResults(this.world, this.roundNames, this.frame, this.qr);
    }
    return this.fb.bytes;
  }

  /** Messages waiting to be sent: [connection id, JSON text]. */
  drainOutbox(): [number, string][] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  /** Same as drainOutbox, as one JSON string ("" when empty) — cheaper to pass to native code. */
  drainOutboxJSON(): string {
    return this.outbox.length ? JSON.stringify(this.drainOutbox()) : '';
  }

  /** Which files the shells should load: sfx/<name>.mp3 and music/<name>.mp3 under assets/audio. */
  audioManifest(): { sfx: string[]; music: string[] } {
    return { sfx: [...SFX_NAMES], music: [...MUSIC_NAMES] };
  }

  /** Sounds to play now. */
  drainSounds(): string[] {
    const w = this.world;
    if (w && w.sounds.length) {
      this.sounds.push(...w.sounds);
      w.sounds = [];
    }
    const out = this.sounds;
    this.sounds = [];
    return out;
  }

  drainSoundsJSON(): string {
    const s = this.drainSounds();
    return s.length ? JSON.stringify(s) : '';
  }

  /** The music track that should be playing right now. */
  music(): string {
    return this.phase === 'playing' ? 'game' : 'lobby';
  }

  /** Browsers keep audio off until the page is interacted with; the lobby then shows a hint. */
  setAudioLocked(locked: boolean): void {
    this.audioLocked = locked;
  }

  onMessage(connId: number, text: string): void {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;
    const slot = this.slotIndex(connId);
    switch (msg.t) {
      case 'join':
        this.join(connId, String(msg.name ?? ''), String(msg.pid ?? `anon-${connId}`));
        break;
      case 'move':
        if (slot >= 0) this.world?.moveCursor(slot, Number(msg.dx) || 0, Number(msg.dy) || 0);
        break;
      case 'skill': {
        const k = Number(msg.k);
        if (slot >= 0 && Number.isInteger(k) && k >= 0 && k < SKILL_COUNT) {
          this.world?.select(slot, k as Skill);
          this.sendState(slot);
        }
        break;
      }
      case 'tap':
        if (slot >= 0) {
          this.world?.apply(slot);
          this.flushEvents();
        }
        break;
      case 'pick': {
        // Sent continuously while a finger slides over the phone's grid.
        const i = Number(msg.i);
        if (slot >= 0 && Number.isInteger(i)) this.world?.pick(slot, i);
        break;
      }
      case 'use': {
        const k = Number(msg.k);
        if (slot >= 0 && Number.isInteger(k) && k >= 0 && k < SKILL_COUNT) {
          this.world?.useOnPicked(slot, k as Skill);
          this.flushEvents();
          this.sendGrid(slot, true);
        }
        break;
      }
      case 'start':
        if (slot >= 0 && slot === this.hostSlot() && this.phase !== 'playing') this.startRound();
        break;
      case 'quit':
        // One player gives up: BYE BYE and the zombies go off as stink bombs.
        if (slot >= 0 && this.phase === 'playing') {
          this.world?.quit(slot);
          this.broadcastState();
        }
        break;
      case 'lobby':
        // Between rounds the host can go back to the lobby, where the big QR code invites more players.
        if (slot >= 0 && slot === this.hostSlot() && this.phase === 'results') this.toLobby();
        break;
      case 'abort':
        // The host ends the round for everyone.
        if (slot >= 0 && slot === this.hostSlot() && this.phase === 'playing') this.endRound();
        break;
    }
  }

  onDisconnect(connId: number): void {
    const s = this.slotIndex(connId);
    if (s < 0) return;
    if (this.phase === 'lobby') this.slots[s] = null;
    else this.slots[s]!.connId = null;
    this.broadcastState();
  }

  /** Every phone connection is gone (e.g. the web relay restarted). */
  dropAllConnections(): void {
    for (let i = 0; i < 4; i++) {
      const s = this.slots[i];
      if (s && !s.isLocal) {
        if (this.phase === 'lobby') this.slots[i] = null;
        else s.connId = null;
      }
    }
  }

  /**
   * Menu on the Apple TV remote, or Escape on the web host: ends a round, or goes from the results
   * back to the lobby. Returns whether it did something (in the lobby, Menu leaves the app).
   */
  remoteAbort(): boolean {
    if (this.phase === 'playing') this.endRound();
    else if (this.phase === 'results') this.toLobby();
    else return false;
    return true;
  }

  private toLobby(): void {
    this.phase = 'lobby';
    this.frame = 0;
    this.broadcastState();
  }

  /** Apple TV remote, or Enter on the web host. */
  remoteStart(): void {
    if (this.splash < SPLASH_FRAMES) { this.splash = SPLASH_FRAMES; return; } // skips the splash
    if (this.phase !== 'playing' && this.slots.some((s) => s)) this.startRound();
  }

  // Local mouse player on the web host — handy for testing without phones.
  addLocalPlayer(): void {
    if (this.slots.some((s) => s?.isLocal) || this.phase === 'playing') return;
    const free = this.slots.indexOf(null);
    if (free < 0) return;
    this.slots[free] = { name: 'MUS', pid: 'local', connId: null, isLocal: true };
    this.sounds.push('join');
    this.broadcastState();
  }
  localSelect(k: number): void {
    const s = this.localSlot();
    if (s >= 0 && k >= 0 && k < SKILL_COUNT) this.world?.select(s, k as Skill);
  }
  localMouse(x: number, y: number): void {
    const s = this.localSlot();
    if (s >= 0) this.world?.setCursor(s, x, y);
  }
  localClick(): void {
    const s = this.localSlot();
    if (s < 0) return;
    this.world?.apply(s);
    this.flushEvents();
  }

  // ---- Internals -----------------------------------------------------------------------------

  private tick(): void {
    this.frame++;
    if (this.splash < SPLASH_FRAMES) {
      if (this.splash === 20) this.sounds.push('spawn');
      if (++this.splash === SPLASH_FRAMES) this.frame = 0;
    }
    if (this.phase !== 'playing' || !this.world) return;
    this.world.step();
    this.flushEvents();
    if (this.frame % 15 === 0) this.broadcastState();
    else if (this.frame % 5 === 0) for (let i = 0; i < 4; i++) this.sendGrid(i, false);
    if (this.world.finished) this.endRound();
  }

  private startRound(): void {
    const active = [0, 1, 2, 3].filter((i) => this.slots[i]);
    if (!active.length) return;
    this.roundNames = this.slots.map((s) => s?.name ?? null);
    this.world = new GameWorld((Math.random() * 0xffffffff) >>> 0, active);
    this.lastGrid = ['', '', '', ''];
    const local = this.localSlot();
    if (local >= 0) this.world.players[local]!.usesCursor = true;
    this.phase = 'playing';
    this.broadcastState();
  }

  private endRound(): void {
    this.phase = 'results';
    this.drainSounds(); // keep the world's last sounds in the queue
    this.sounds.push('win');
    this.frame = 0;
    this.broadcastState();
    // Players who left during the round free their slot now.
    for (let i = 0; i < 4; i++) {
      const s = this.slots[i];
      if (s && s.connId === null && !s.isLocal) this.slots[i] = null;
    }
  }

  /** The first connected phone decides when to start; a local player is used if no phone is in. */
  private hostSlot(): number {
    const phone = this.slots.findIndex((s) => s?.connId != null);
    return phone >= 0 ? phone : this.localSlot();
  }

  private localSlot(): number {
    return this.slots.findIndex((s) => s?.isLocal);
  }

  private slotIndex(connId: number): number {
    return this.slots.findIndex((s) => s?.connId === connId);
  }

  private join(connId: number, rawName: string, pid: string): void {
    const name = Host.cleanName(rawName);
    // A phone that reloads (or reconnects) gets its old slot back.
    const existing = this.slots.findIndex((s) => s?.pid === pid);
    if (existing >= 0) {
      const s = this.slots[existing]!;
      s.connId = connId;
      if (name) s.name = name;
      this.broadcastState();
      return;
    }
    if (this.phase === 'playing') {
      this.send(connId, { t: 'full', msg: 'En runda pågår. Du kommer med i nästa!', retry: true });
      return;
    }
    const free = this.slots.indexOf(null);
    if (free < 0) {
      this.send(connId, { t: 'full', msg: 'Spelet är fullt (max 4 spelare).', retry: true });
      return;
    }
    this.slots[free] = { name: name || PlayerColors.names[free], pid, connId, isLocal: false };
    this.sounds.push('join');
    this.broadcastState();
  }

  static cleanName(s: string): string {
    return [...s.toUpperCase()].filter((c) => NAME_CHARACTERS.has(c)).join('').slice(0, 8).trim();
  }

  private flushEvents(): void {
    const w = this.world;
    if (!w || !w.events.length) return;
    const dirty = new Set<number>();
    for (const e of w.events) {
      switch (e.kind) {
        case 'assigned': this.sendEvent(e.slot, 'ok'); break;
        case 'missed': this.sendEvent(e.slot, 'miss'); break;
        case 'brain': this.sendEvent(e.slot, 'brain'); dirty.add(e.slot); break;
        case 'inventory':
        case 'saved': dirty.add(e.slot); break;
      }
    }
    w.events = [];
    for (const s of dirty) this.sendState(s);
  }

  private send(connId: number, obj: unknown): void {
    this.outbox.push([connId, JSON.stringify(obj)]);
  }

  /** The phone's zombie grid, sent between full state updates whenever it has changed. */
  private sendGrid(slot: number, always: boolean): void {
    const id = this.slots[slot]?.connId;
    const codes = this.world?.zombieCodes(slot) ?? '';
    const flags = this.world?.zombieFlags(slot) ?? '';
    if (id == null || !codes || (!always && codes + flags === this.lastGrid[slot])) return;
    this.lastGrid[slot] = codes + flags;
    this.send(id, { t: 'z', z: codes, f: flags });
  }

  private sendEvent(slot: number, e: string): void {
    const id = this.slots[slot]?.connId;
    if (id != null) this.send(id, { t: 'ev', e });
  }

  private broadcastState(): void {
    for (let i = 0; i < 4; i++) this.sendState(i);
  }

  private sendState(slot: number): void {
    const s = this.slots[slot];
    if (!s || s.connId == null) return;
    const w = this.world;
    const p = w?.players[slot] ?? null;
    const m: Record<string, unknown> = {
      t: 'state',
      phase: this.phase,
      slot,
      name: s.name,
      color: PlayerColors.hex[slot],
      colorName: PlayerColors.names[slot],
      host: this.hostSlot() === slot,
      players: this.slots.flatMap((o, i) => (o ? [{ name: o.name, color: PlayerColors.hex[i] }] : [])),
      inv: p ? p.inventory : new Array(SKILL_COUNT).fill(0),
      quit: p ? p.quit : false,
      sel: p ? p.selected : 0,
    };
    if (w && p) {
      m.saved = p.saved;
      m.dead = p.dead;
      m.left = w.remaining(slot);
      m.time = Math.max(0, Math.floor((w.timeLeft + 59) / 60));
      m.z = w.zombieCodes(slot);
      m.f = w.zombieFlags(slot);
      m.pick = p.picked;
      this.lastGrid[slot] = (m.z as string) + (m.f as string);
    }
    if (this.phase === 'results' && w) {
      m.results = w.ranking().map((i) => ({
        name: this.roundNames[i] ?? PlayerColors.names[i],
        color: PlayerColors.hex[i],
        saved: w.players[i]!.saved,
        dead: w.players[i]!.dead,
      }));
    }
    this.send(s.connId, m);
  }
}
