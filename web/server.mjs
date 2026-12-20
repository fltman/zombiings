// Zombiings web server.
//
// Serves the game screen (open it on the computer that is connected to the TV), the phone
// controller page, and relays messages between the phones and the game screen over WebSocket.
// The game itself runs in the browser; this server only passes messages along.
//
//   npm start            then open http://localhost:47800 on the big screen
//   PORT=8000 npm start  to use another port
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-generator';
import { WebSocketServer } from 'ws';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 47800;

function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, addrs]) =>
    (addrs ?? []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')).map((a) => ({ name, ip: a.address })),
  );
  return (all.find((a) => a.name === 'en0') ?? all.find((a) => /^(en|eth|wlan)/.test(a.name)) ?? all[0])?.ip ?? 'localhost';
}

const joinURL = () => `http://${lanAddress()}:${PORT}/m`;

function qrFor(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const size = q.getModuleCount();
  let bits = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) bits += q.isDark(r, c) ? '1' : '0';
  return { size, bits };
}

const read = (p) => readFileSync(join(root, p));
const routes = {
  '/': () => ['text/html; charset=utf-8', read('web/public/index.html')],
  '/core.js': () => {
    if (!existsSync(join(root, 'dist/core.js'))) throw new Error('dist/core.js saknas – kör npm run build:core');
    return ['text/javascript; charset=utf-8', read('dist/core.js')];
  },
  '/icon.png': () => ['image/png', read('web/public/icon.png')],
  '/m': () => ['text/html; charset=utf-8', read('phone/controller.html').toString().replace('__WSPORT__', String(PORT))],
};

// Sound files: /audio/sfx/<name>.mp3 and /audio/music/<name>.mp3 from assets/audio.
function serveAudio(path, res) {
  const m = /^\/audio\/(sfx|music)\/([a-z0-9_-]+)\.mp3$/.exec(path);
  const file = m && join(root, 'assets/audio', m[1], `${m[2]}.mp3`);
  if (!file || !existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Hittades inte');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'max-age=60' }).end(readFileSync(file));
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path.startsWith('/audio/')) return serveAudio(path, res);
  const route = routes[path];
  if (!route) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Hittades inte');
    return;
  }
  try {
    const [type, body] = route();
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(e.message ?? e));
  }
});

// ---- Relay ----------------------------------------------------------------------------------
// One game screen ("host") at a time; every phone gets a number. Phone → host messages are wrapped
// as {t:'msg', id, data}; the host sends back [[id, data], ...] batches.

const wss = new WebSocketServer({ server });
let host = null;
const phones = new Map();
let nextId = 1;

wss.on('connection', (ws, req) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;

  if (path === '/host') {
    if (host) host.close(4001, 'ny spelskärm');
    host = ws;
    // A new game screen starts from an empty lobby: let the phones reconnect and join again.
    for (const p of phones.values()) p.close(4000, 'ny spelskärm');
    phones.clear();
    const url = joinURL();
    ws.send(JSON.stringify({ t: 'info', url, qr: qrFor(url) }));
    console.log(`Spelskärm ansluten. Mobilerna går till ${url}`);
    ws.on('message', (raw) => {
      let batch;
      try { batch = JSON.parse(raw.toString()); } catch { return; }
      if (!Array.isArray(batch)) return;
      for (const [id, data] of batch) {
        const p = phones.get(id);
        if (p && p.readyState === p.OPEN) p.send(String(data));
      }
    });
    ws.on('close', () => { if (host === ws) host = null; });
    return;
  }

  const id = nextId++;
  phones.set(id, ws);
  ws.on('message', (raw) => {
    if (host && host.readyState === host.OPEN) host.send(JSON.stringify({ t: 'msg', id, data: raw.toString() }));
  });
  ws.on('close', () => {
    if (phones.get(id) === ws) phones.delete(id);
    if (host && host.readyState === host.OPEN) host.send(JSON.stringify({ t: 'bye', id }));
  });
});

server.listen(PORT, () => {
  console.log('');
  console.log('  ZOMBIINGS');
  console.log(`  Spelskärm (öppna på datorn vid TV:n):  http://localhost:${PORT}`);
  console.log(`  Mobilerna (via QR-koden):              ${joinURL()}`);
  console.log('');
});
