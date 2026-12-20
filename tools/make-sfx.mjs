// Generates the game's sound effects with ElevenLabs' sound generation API.
//
//   ELEVENLABS_API_KEY=... npm run sfx            # makes the sounds that are missing
//   npm run sfx -- --force explode splat          # remakes the named sounds
//
// The key can also be put in a .env file in the project root (ELEVENLABS_API_KEY=...); .env is
// git-ignored. Prompts and lengths live in assets/audio/sfx.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'assets/audio/sfx');

function apiKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY.trim();
  const envFile = join(root, '.env');
  if (existsSync(envFile)) {
    const line = readFileSync(envFile, 'utf8').split('\n').find((l) => l.startsWith('ELEVENLABS_API_KEY='));
    if (line) return line.slice('ELEVENLABS_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
}

const key = apiKey();
if (!key) {
  console.error('Ingen ElevenLabs-nyckel. Sätt ELEVENLABS_API_KEY i miljön eller i .env i projektroten.');
  process.exit(1);
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const only = args.filter((a) => !a.startsWith('--'));
const prompts = Object.entries(JSON.parse(readFileSync(join(root, 'assets/audio/sfx.json'), 'utf8'))).filter(([name]) => !name.startsWith('_'));

mkdirSync(outDir, { recursive: true });
let made = 0, failed = 0;
for (const [name, { text, seconds }] of prompts) {
  if (only.length && !only.includes(name)) continue;
  const file = join(outDir, `${name}.mp3`);
  if (existsSync(file) && !force) continue;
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
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  made++;
  console.log('klar');
}
console.log(`\n${made} ljud skapade${failed ? `, ${failed} misslyckades` : ''}. Filerna ligger i assets/audio/sfx/.`);
