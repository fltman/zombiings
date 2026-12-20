// Generates the game's sound effects with ElevenLabs' sound generation API and evens out their
// levels with ffmpeg.
//
//   npm run sfx                          # makes the sounds that are missing
//   npm run sfx -- --force explode       # remakes the named sounds
//   npm run sfx -- --levels              # only redo the level adjustment (no API calls)
//
// The key is read from ELEVENLABS_API_KEY in the environment, or from a .env file in the project
// root (git-ignored). Prompts, lengths and loudness live in assets/audio/sfx.json.
//
// ElevenLabs' originals are kept in assets/audio/sfx-raw/. The game's files in assets/audio/sfx/ are
// always made from those, so adjusting levels again never re-encodes an already re-encoded file.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rawDir = join(root, 'assets/audio/sfx-raw');
const outDir = join(root, 'assets/audio/sfx');
const DEFAULT_LEVEL = -18; // target mean loudness in dB; sfx.json can set "level" per sound

function apiKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY.trim();
  const envFile = join(root, '.env');
  if (existsSync(envFile)) {
    const line = readFileSync(envFile, 'utf8').split('\n').find((l) => l.startsWith('ELEVENLABS_API_KEY='));
    if (line) return line.slice('ELEVENLABS_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Raises or lowers a sound to the target mean loudness, with a limiter so peaks stay below -1 dB. */
function level(name, target) {
  const raw = join(rawDir, `${name}.mp3`);
  const out = join(outDir, `${name}.mp3`);
  // volumedetect reports on stderr, so send stderr to stdout to read it.
  const text = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -i "$0" -af volumedetect -f null - 2>&1', raw], { encoding: 'utf8' });
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(text)?.[1]);
  if (!Number.isFinite(mean)) {
    copyFileSync(raw, out);
    return null;
  }
  const gain = Math.max(-30, Math.min(30, target - mean));
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', raw,
    '-af', `volume=${gain.toFixed(1)}dB,alimiter=limit=0.89:level=false`,
    '-codec:a', 'libmp3lame', '-q:a', '2', out,
  ]);
  return gain;
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const levelsOnly = args.includes('--levels');
const only = args.filter((a) => !a.startsWith('--'));
const prompts = Object.entries(JSON.parse(readFileSync(join(root, 'assets/audio/sfx.json'), 'utf8')))
  .filter(([name]) => !name.startsWith('_'))
  .filter(([name]) => !only.length || only.includes(name));

mkdirSync(rawDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

const key = levelsOnly ? null : apiKey();
if (!levelsOnly && !key) {
  console.error('Ingen ElevenLabs-nyckel. Sätt ELEVENLABS_API_KEY i miljön eller i .env i projektroten.');
  process.exit(1);
}

let made = 0, failed = 0;
const changed = [];
if (!levelsOnly) {
  for (const [name, { text, seconds }] of prompts) {
    if (existsSync(join(rawDir, `${name}.mp3`)) && !force) continue;
    process.stdout.write(`${name.padEnd(8)} … `);
    const res = await fetch('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128', {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, duration_seconds: seconds, prompt_influence: 0.5 }),
    });
    if (!res.ok) {
      failed++;
      console.log(`misslyckades (${res.status}): ${(await res.text()).slice(0, 200)}`);
      if (res.status === 401) break;
      continue;
    }
    writeFileSync(join(rawDir, `${name}.mp3`), Buffer.from(await res.arrayBuffer()));
    changed.push(name);
    made++;
    console.log('klar');
  }
}

const toLevel = levelsOnly ? prompts.map(([n]) => n) : changed;
if (toLevel.length) {
  if (!hasFfmpeg()) {
    console.log('\nffmpeg saknas, så ljudnivåerna justeras inte (brew install ffmpeg). Originalen används.');
    for (const name of toLevel) copyFileSync(join(rawDir, `${name}.mp3`), join(outDir, `${name}.mp3`));
  } else {
    console.log('\nJusterar ljudnivåer:');
    const levels = Object.fromEntries(prompts.map(([n, p]) => [n, p.level ?? DEFAULT_LEVEL]));
    for (const name of toLevel) {
      if (!existsSync(join(rawDir, `${name}.mp3`))) continue;
      const gain = level(name, levels[name]);
      console.log(`  ${name.padEnd(8)} ${gain === null ? 'oförändrad' : `${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB → ${levels[name]} dB`}`);
    }
  }
}
if (!levelsOnly) console.log(`\n${made} ljud skapade${failed ? `, ${failed} misslyckades` : ''}. Filerna ligger i assets/audio/sfx/.`);
