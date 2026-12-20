// Speaker lines for the product video (npm run video:vo). Needs ELEVENLABS_API_KEY in the
// environment or .env. Writes dist/video/vo/<id>.mp3; existing files are kept.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const VOICE = 'W1OXFQz7sz1Ast1L8gUi'; // deep Swedish movie-trailer narrator
export const LINES = {
  v1: 'Fyra spelare. En skärm. Och tjugo hungriga zombier var.',
  v2: 'Skanna koden – och mobilen blir din handkontroll.',
  v4: 'Dra fingret över dina zombier… välj en… och ge den en förmåga.',
  v5: 'Gräv dig ner.',
  v6: 'Bygg broar.',
  v7: 'Klättra.',
  v8: 'Sväva.',
  v9: 'Hacka dig fram.',
  v10: 'Eller… stinkbomba alltihop.',
  v11: 'Först till hjärnfabriken vinner.',
  v12: 'Och den som ger upp… säger bye bye.',
  v13: 'Zombiings. Spela på webben – eller på Apple TV.',
};

let key = process.env.ELEVENLABS_API_KEY;
if (!key && existsSync('.env')) key = /ELEVENLABS_API_KEY=(\S+)/.exec(readFileSync('.env', 'utf8'))?.[1];
if (!key) { console.error('ELEVENLABS_API_KEY saknas'); process.exit(1); }
const force = process.argv.includes('--force');
mkdirSync('dist/video/vo', { recursive: true });
for (const [id, text] of Object.entries(LINES)) {
  const out = `dist/video/vo/${id}.mp3`;
  if (existsSync(out) && !force) continue;
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_v4', language_code: 'sv' }),
  });
  if (!r.ok) { console.error(id, r.status, (await r.text()).slice(0, 200)); process.exit(1); }
  writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  console.log(id.padEnd(4), '… klar');
}
