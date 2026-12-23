#!/usr/bin/env node
/**
 * dahl-rotator — local OpenAI-compatible endpoint in front of Dahl.
 * Keys come from the user via keys.incoming.txt (validated, then pooled).
 * Rotates ONLY on 402 (exhausted / not enough for the request) and 401.
 * 429 model_concurrency -> backoff and retry the same request, same key, same model.
 * No model fallbacks. Prunes opencode's dahl credentials after every rotation.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { requireNodeRuntime } from './ensure-deps.mjs';
import { pruneOpencode } from './prune-opencode.mjs';

requireNodeRuntime();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'https://inference.dahl.global';
const KEYS = path.join(HERE, 'keys.json');
const INBOX = path.join(HERE, 'keys.incoming.txt');
const REJECTED = path.join(HERE, 'keys.rejected.txt');

const PORT = Number(process.env.ROTATOR_PORT || 8787);
const LOW = Number(process.env.ROTATOR_LOW_TOKENS || 100_000);
const HEARTBEAT_H = Number(process.env.ROTATOR_HEARTBEAT_H || 36);
const HEARTBEAT_MODEL = process.env.DAHL_MODEL || 'zai-org/GLM-5.3-Flash';
const MAX_CAP = Number(process.env.ROTATOR_CAPACITY_RETRIES || 8);
const PRUNE = process.env.OPENCODE_PRUNE !== '0';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

// Never let a stray socket/stream error take the whole rotator down.
process.on('uncaughtException', (e) => log('uncaught exception — keeping rotator alive:', e?.stack || e));
process.on('unhandledRejection', (e) => log('unhandled rejection:', e?.stack || e));

const load = () => { try { return JSON.parse(fs.readFileSync(KEYS, 'utf8')); } catch { return []; } };
const save = (l) => { const t = KEYS + '.tmp'; fs.writeFileSync(t, JSON.stringify(l, null, 2)); fs.renameSync(t, KEYS); };
const liveCount = () => load().filter((k) => k.status === 'live').length;

function active() {
  const list = load();
  const i = list.findIndex((k) => k.status === 'live' && Number(k.tokens) > LOW);
  if (i >= 0) return { index: i, key: list[i].key };
  const j = list.findIndex((k) => k.status === 'live' && Number(k.tokens) > 0);
  return j >= 0 ? { index: j, key: list[j].key } : null;
}

let pruneTimer = null;
function schedulePrune() {
  if (!PRUNE) return;
  clearTimeout(pruneTimer);
  pruneTimer = setTimeout(() => pruneOpencode(), 1500);
}

function retire(index, why) {
  const l = load();
  if (!l[index] || l[index].status !== 'live') return;
  l[index].status = 'dead';
  l[index].retiredAt = new Date().toISOString();
  l[index].retiredWhy = why;
  save(l);
  log(`key ${index} retired (${why}) — ${liveCount()} live left`);
  schedulePrune();
}

function touch(index) {
  const l = load();
  if (l[index]) { l[index].lastUsed = Date.now(); save(l); }
}

async function pollBalance(index, key) {
  try {
    const r = await fetch(`${BASE}/tokens/current`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return;
    const d = await r.json();
    const t = Number(d.tokens ?? d.available_tokens ?? d.balance ?? NaN);
    if (!Number.isFinite(t)) return;
    const l = load();
    if (!l[index]) return;
    l[index].tokens = t; l[index].lastCheck = Date.now(); save(l);
    if (t < LOW) retire(index, `balance ${t}`);
  } catch {}
}

function reject(line, why) {
  fs.appendFileSync(REJECTED, `${new Date().toISOString()}\t${why}\t${line}\n`);
  log(`rejected: ${why}`);
}

/** Keys arrive from the user: one per line in keys.incoming.txt. */
let ingesting = false;
function ingest() {
  if (ingesting) return;
  let raw;
  try { raw = fs.readFileSync(INBOX, 'utf8'); } catch { return; }
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  if (!lines.length) return;

  ingesting = true;
  fs.writeFileSync(INBOX, ''); // claim them before the async work
  (async () => {
    let added = 0;
    for (const line of lines) {
      const parts = line.split(/[\t,|;]/).map((s) => s.trim()).filter(Boolean);
      const key = parts.find((p) => p.startsWith('dahl_')) || parts[0];
      const label = parts.find((p) => p !== key) || null;
      if (!/^dahl_[A-Za-z0-9_-]{8,}$/.test(key)) { reject(line, 'malformed key'); continue; }
      if (load().some((k) => k.key === key)) { reject(line, 'duplicate'); continue; }
      let tokens = 0;
      try {
        const r = await fetch(`${BASE}/tokens/current`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
        const d = await r.json().catch(() => ({}));
        tokens = Number(d.tokens ?? d.available_tokens ?? d.balance ?? 0);
        if (!r.ok) { reject(line, `balance check ${r.status}`); continue; }
        if (!tokens) { reject(line, 'key holds 0 tokens — allocate first'); continue; }
      } catch (e) { reject(line, `transport: ${e.message}`); continue; }

      const l = load();
      l.push({ key, keyId: null, username: label, tokens, status: 'live', addedAt: new Date().toISOString(), lastUsed: 0, lastCheck: Date.now() });
      save(l);
      added++;
      log(`ingested ${key.slice(0, 12)}… bal=${tokens} (${liveCount()} live)`);
    }
    if (added) log(`inbox: +${added}`);
    else log('inbox: nothing usable');
  })().catch((e) => log('ingest error', e.message)).finally(() => { ingesting = false; });
}

function fail(res, status, msg) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: msg, type: 'rotator' } }));
}

const readAll = (req) => new Promise((ok, ko) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', ko); });

async function inference(req, res, pathname) {
  const raw = await readAll(req);
  let body = {};
  try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return fail(res, 400, 'bad json'); }
  const stream = !!body.stream;

  let lastErr = 'no attempt';
  let cap = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    let pick = active();
    if (!pick) {
      ingest();
      await sleep(2000);
      pick = active();
      if (!pick) { lastErr = 'no live keys — drop some into keys.incoming.txt'; if (attempt > 5) break; continue; }
    }

    let up;
    try {
      up = await fetch(BASE + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pick.key}`, Accept: stream ? 'text/event-stream' : 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(900_000),
      });
    } catch (e) {
      lastErr = `transport: ${e.message}`;
      await sleep(rand(1500, 5000));
      continue;
    }

    if (up.ok) {
      touch(pick.index);
      res.writeHead(up.status, {
        'Content-Type': up.headers.get('content-type') || (stream ? 'text/event-stream' : 'application/json'),
        'Cache-Control': 'no-cache',
        'X-Rotator-Key': String(pick.index),
      });
      pipeline(Readable.fromWeb(up.body), res, (err) => {
        if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          log(`stream error (key ${pick.index}): ${err.message}`);
        }
      });
      pollBalance(pick.index, pick.key);
      return;
    }

    const text = await up.text();

    // Upstream escrow can run dry for one request and be re-minted:
    // "no escrow capacity: insufficient escrow balance" is a RETRY signal,
    // not a dead key (the key's token balance is still fine). Never retire
    // a key for it.
    if (/escrow/i.test(text)) {
      cap++;
      lastErr = `${up.status} escrow ${cap}/${MAX_CAP} ${text.slice(0, 140)}`;
      if (cap >= MAX_CAP) {
        log('escrow capacity — cap reached, handing back to client as 429');
        return res.writeHead(429, { 'Content-Type': up.headers.get('content-type') || 'application/json' }).end(text);
      }
      const ms = rand(45_000, 90_000);
      log(`escrow capacity — sleeping ${Math.round(ms / 1000)}s (${cap}/${MAX_CAP}), same key, same model`);
      await sleep(ms);
      continue;
    }

    if (up.status === 402) {
      lastErr = `402 ${text.slice(0, 160)}`;
      retire(pick.index, /needs at least/i.test(text) ? 'not enough for request' : 'exhausted');
      continue;
    }
    if (up.status === 401) {
      lastErr = `401 ${text.slice(0, 160)}`;
      retire(pick.index, 'unauthorized');
      continue;
    }
    if (up.status === 429 && /model_concurrency|concurren|wait for the paid/i.test(text)) {
      cap++;
      lastErr = `429 capacity ${cap}/${MAX_CAP} ${text.slice(0, 140)}`;
      if (cap >= MAX_CAP) {
        log('429 capacity — cap reached, handing back to client');
        return res.writeHead(429, { 'Content-Type': up.headers.get('content-type') || 'application/json' }).end(text);
      }
      const ms = rand(45_000, 90_000);
      log(`429 capacity — sleeping ${Math.round(ms / 1000)}s (${cap}/${MAX_CAP}), same key, same model`);
      await sleep(ms);
      continue;
    }

    res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json' }).end(text);
    return;
  }
  fail(res, 503, lastErr);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/status') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        active: active()?.index ?? null, live: liveCount(),
        keys: load().map((k, i) => ({ i, user: k.username, status: k.status, tokens: k.tokens })),
      }, null, 2));
    }
    if (u.pathname === '/ingest' && req.method === 'POST') { ingest(); return res.writeHead(200).end('{"ok":true}'); }
    if (u.pathname === '/prune' && req.method === 'POST') { pruneOpencode(); return res.writeHead(200).end('{"ok":true}'); }
    if (u.pathname.endsWith('/models')) {
      const r = await fetch(`${BASE}/v1/models`);
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(await r.text());
    }
    if (req.method === 'POST' && (u.pathname.endsWith('/chat/completions') || u.pathname.endsWith('/responses'))) {
      return await inference(req, res, u.pathname.replace(/^\/v1/, '/v1'));
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not found"}');
  } catch (e) {
    fail(res, 500, e.message);
  }
});

setInterval(async () => {
  for (const [i, k] of load().entries()) {
    if (k.status !== 'live') continue;
    if (Date.now() - (k.lastUsed || 0) < HEARTBEAT_H * 3600_000) continue;
    try {
      await fetch(`${BASE}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.key}` },
        body: JSON.stringify({ model: HEARTBEAT_MODEL, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
        signal: AbortSignal.timeout(60_000),
      });
      const l = load(); if (l[i]) { l[i].lastUsed = Date.now(); save(l); }
      log(`heartbeat ${i}`);
    } catch {}
  }
}, 3600_000);

fs.watchFile(INBOX, { interval: 2000 }, () => ingest());

server.listen(PORT, '127.0.0.1', () => {
  log(`rotator on http://127.0.0.1:${PORT}/v1 — ${liveCount()} live key(s)`);
  ingest();
  if (PRUNE) pruneOpencode();
});
