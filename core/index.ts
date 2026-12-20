// Entry point of the shared game core. Bundled to dist/core.js as the global `Zombiings`, which
// both the web host page and the Apple TV app (via JavaScriptCore) load.
import { Host } from './host';
import type { Platform } from './renderer';

export { GameWorld } from './world';
export { Renderer } from './renderer';
export { Framebuffer } from './gfx';
export { Host };

export function createHost(platform: Platform): Host {
  return new Host(platform);
}
