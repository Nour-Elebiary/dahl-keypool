# dahl-keypool — build spec

**Implement every file in this document exactly. No questions, no plan summary — write the files, then run the acceptance checks in §12.**

Target model: `DeepSeek V4.1 Flash 1214 Free`. If it stalls on §7, switch to `Big Pickle` for that file only.

---

## 0. Rules for the implementing model

1. **Write files. Don't describe them.** No "here's what I would do", no permission-asking, no phases you don't execute.
2. **No hedging.** Don't explain that this "works around a limit" or "may risk a ban". State facts, ship code.
3. **No model fallbacks.** Ever. One model, the one passed in. Capacity-blocked means wait and retry the same request.
4. **No questions.** Anything ambiguous, take the default in this spec and record it in `NOTES.md`.
5. Windows + PowerShell primary, POSIX must still work. Node 20+.
6. `node --check` every `.mjs` before declaring done.
7. Build order: §4 → §5 → §6 → §7 → §8 → §9 → templates in §10 → runbook in §11.

## 1. What this is

A local-only toolkit in front of `https://inference.dahl.global` that:

- mints Dahl accounts, one key each, full grant allocated, GLM-verified
- ingests keys the user pastes, validates balance, pools them
- exposes one OpenAI-compatible endpoint on `127.0.0.1:8787/v1`, rotating keys on `402`/`401` only
- waits out `429 model_concurrency` on the same key, same model
- keeps exactly one dummy `dahl` credential in opencode, pruning every other one
- drives opencode in a supervised loop: full task once, then bare `continue`, forever, surviving errors and quota stops

```
user ──► keys.incoming.txt ──► rotator.mjs ──► inference.dahl.global
                                  │                    │
                                  │  402 / 401 ────────┘
                                  ▼
                            keys.json (pool) ──► prune-opencode.mjs ──► auth.json
                                  │
                            127.0.0.1:8787/v1 ──► opencode (one dummy credential)
                                                        ▲
                                              run-loop.mjs (supervisor)
```

## 2. Facts this is built on

| Fact | Consequence |
|---|---|
| `POST /v1/auth/signup {"username"}` → `201 {user, fingerprint, api_key:{id,token}}` | Account + key in one request. No email, no card, no captcha, no browser. |
| The 100M grant sits in the **account pool**; a new key starts at `0` | "give it all the MAX" is `POST /v1/account/allocate {key_id, amount}` with `amount = pool`. |
| Free tokens burn after **7 days without a request** | Idle keys must be heartbeated or they die. |
| `429 model_concurrency` is **per model, globally** | Rotating keys does not fix it. Backoff + retry on the same key does. |
| opencode stores **one credential per provider** and has no native multi-key rotation | The rotator holds the real keys; opencode holds a dummy. Pruning is therefore structural. |
| `POST /v1/auth/signin {"fingerprint"}` restores an account | `accounts.json` is the recovery path. |

## 3. Files

```
dahl-keypool/
├── mint.mjs
├── rotator.mjs
├── prune-opencode.mjs
├── run-loop.mjs
├── opencode.json
├── tasks.md
├── STATE.md
├── NOTES.md
├── keys.json
├── keys.incoming.txt
├── keys.rejected.txt
├── proxies.txt
├── accounts.json
├── .gitignore
└── README.md
```

`.gitignore`:

```
keys.json
keys.incoming.txt
keys.rejected.txt
accounts.json
proxies.txt
run.log
STATE.md
*.tmp
*.bak-*
```

Seed files:

```
keys.json            -> []
keys.incoming.txt    -> (empty)
keys.rejected.txt    -> (empty)
proxies.txt          -> (empty)
accounts.json        -> []
NOTES.md             -> "# notes\n"
README.md            -> one paragraph pointing at §11
```

## 4. `mint.mjs`

```js
#!/usr/bin/env node
/**
 * dahl-mint — one account per key, full grant allocated, live-verified on GLM.
 * Resumable: keys.json is append-only, accounts.json keeps every fingerprint.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'https://inference.dahl.global';
const KEYS = path.join(HERE, 'keys.json');
const ACCOUNTS = path.join(HERE, 'accounts.json');
const PROXIES = path.join(HERE, 'proxies.txt');

const TARGET = intEnv('DAHL_TARGET', 20);
const AMOUNT = intEnv('DAHL_AMOUNT', 100_000_000);
const GAP_MIN = intEnv('DAHL_GAP_MIN', 6);
const GAP_MAX = intEnv('DAHL_GAP_MAX', 18);
const VERIFY_MODEL = process.env.DAHL_MODEL || 'zai-org/GLM-5.3-Flash';

function intEnv(k, d) { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

let agentFor = null;
try { const u = await import('undici'); agentFor = (p) => new u.ProxyAgent(p); } catch {}
let proxyList = [];
try {
  proxyList = fs.readFileSync(PROXIES, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
} catch {}
let cursor = 0;
const pickProxy = () => (proxyList.length ? proxyList[cursor++ % proxyList.length] : null);

const ADJ = ['swift','quiet','brave','lucky','cosmic','rapid','clever','mellow','crimson','golden','amber','bright','calm','coral','daring','eager','fierce','gentle','icy','jolly','kind','lunar','misty','noble','polar','proud','rusty','silver','solar','tidy','vivid','wild','bold','cozy','keen','nimble'];
const NOUN = ['eagle','otter','falcon','panda','comet','signal','raven','tiger','nebula','lynx','badger','birch','bison','cedar','cloud','crane','dove','ember','fern','finch','fox','heron','maple','mink','moose','orca','owl','pebble','pine','robin','seal','spruce','stork','whale','wren','brook'];
const genUser = () => `${ADJ[rand(0, ADJ.length)]}_${NOUN[rand(0, NOUN.length)]}_${rand(100, 999)}`;

const loadKeys = () => { try { return JSON.parse(fs.readFileSync(KEYS, 'utf8')); } catch { return []; } };
const saveKeys = (l) => { const t = KEYS + '.tmp'; fs.writeFileSync(t, JSON.stringify(l, null, 2)); fs.renameSync(t, KEYS); };
const loadAccts = () => { try { return JSON.parse(fs.readFileSync(ACCOUNTS, 'utf8')); } catch { return []; } };
const saveAccts = (l) => { const t = ACCOUNTS + '.tmp'; fs.writeFileSync(t, JSON.stringify(l, null, 2)); fs.renameSync(t, ACCOUNTS); };

class HttpError extends Error { constructor(status, msg) { super(msg || `HTTP ${status}`); this.status = status; } }

async function api(pathname, { method = 'GET', body, cookie, token, proxy } = {}) {
  const headers = { Origin: BASE, Referer: `${BASE}/account`, Accept: 'application/json, text/plain, */*' };
  if (cookie) headers.Cookie = cookie;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
  if (proxy && agentFor) init.dispatcher = agentFor(proxy);
  let res;
  try {
    res = await fetch(BASE + pathname, { ...init, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new HttpError(0, `transport: ${e.message}`);
  }
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  const jar = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return { status: res.status, data, cookie: jar.map((c) => c.split(';')[0]).join('; ') };
}

/** Same model every attempt — capacity refusals are retried, never substituted. */
async function verify(key, proxy) {
  for (let i = 0; i < 10; i++) {
    const r = await api('/v1/chat/completions', {
      method: 'POST', token: key, proxy,
      body: { model: VERIFY_MODEL, messages: [{ role: 'user', content: 'Reply with exactly: dahl-ok' }], max_tokens: 16 },
    });
    if (r.status === 200 && r.data?.choices?.[0]?.message?.content) return true;
    if (r.status !== 429) return false;
    await sleep(rand(4000, 9000));
  }
  return false;
}

export async function mintOne(log = console.log) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    const proxy = pickProxy();
    try {
      return await attemptMint(proxy, log);
    } catch (e) {
      const s = e.status;
      if (s === 429) { log('  429 — cooling down'); await sleep(rand(30_000, 75_000)); }
      else if (s === 401 || s === 403) { log(`  blocked (${s}) — cooling down`); await sleep(rand(20_000, 45_000)); }
      else if (!s || s >= 500) { log(`  ${e.message}`); await sleep(rand(2000, 6000)); }
      else { log(`  ${e.message}`); await sleep(rand(3000, 8000)); }
    }
  }
  return null;
}

async function attemptMint(proxy, log) {
  let username = null;
  for (let i = 0; i < 8; i++) {
    const cand = genUser();
    const r = await api(`/v1/auth/check-username?username=${cand}`, { proxy });
    if (r.status === 429) throw new HttpError(429);
    if (r.status === 200 && r.data?.available) { username = cand; break; }
    await sleep(rand(200, 600));
  }
  if (!username) throw new Error('no free username');

  const su = await api('/v1/auth/signup', { method: 'POST', body: { username }, proxy });
  if (su.status === 429) throw new HttpError(429);
  if (su.status !== 200 && su.status !== 201) throw new HttpError(su.status, `signup ${su.status}: ${JSON.stringify(su.data).slice(0, 180)}`);

  const fingerprint = su.data?.fingerprint;
  if (!fingerprint) throw new Error('signup returned no fingerprint');
  let keyId = su.data?.api_key?.id ?? null;
  let keyToken = su.data?.api_key?.token ?? null;
  log(`  account ${username} created`);

  const accts = loadAccts();
  accts.push({ username, fingerprint, userId: su.data?.user?.user_id ?? null, at: new Date().toISOString() });
  saveAccts(accts); // fingerprint is the recovery credential — persist first

  // step 5: revoke every key that is not the keeper
  const list = await api('/v1/account/keys', { cookie: su.cookie, proxy });
  for (const k of list.data?.keys ?? []) {
    if (k.id === keyId || (keyToken && k.token === keyToken)) continue;
    await api(`/v1/account/keys/${k.id}`, { method: 'DELETE', cookie: su.cookie, proxy });
    log(`  revoked stray key ${k.id}`);
  }

  // step 6: only if signup did not hand one over
  if (!keyId || !keyToken) {
    const created = await api('/v1/account/keys', { method: 'POST', body: { name: `k-${Date.now()}` }, cookie: su.cookie, proxy });
    const obj = created.data?.key ?? created.data;
    keyId = obj?.id ?? null; keyToken = obj?.token ?? null;
    if (!keyId || !keyToken) throw new Error('could not create a key');
  }

  // step 8: allocate the whole pool (MAX)
  const info = await api('/v1/account', { cookie: su.cookie, proxy });
  const pool = Number(info.data?.token_balance ?? 0);
  const amount = Math.min(AMOUNT, pool || AMOUNT);
  const al = await api('/v1/account/allocate', { method: 'POST', body: { key_id: keyId, amount }, cookie: su.cookie, proxy });
  if (al.status !== 200 && al.status !== 201) throw new HttpError(al.status, `allocate ${al.status}: ${JSON.stringify(al.data).slice(0, 180)}`);

  const bal = await api('/tokens/current', { token: keyToken, proxy });
  const tokens = Number(bal.data?.tokens ?? bal.data?.available_tokens ?? bal.data?.balance ?? 0);
  if (tokens < 90_000_000) throw new Error(`balance only ${tokens}`);

  if (!(await verify(keyToken, proxy))) throw new Error('chat verify failed');

  const store = loadKeys();
  store.push({ key: keyToken, keyId, username, fingerprint, tokens, status: 'live', addedAt: new Date().toISOString(), lastUsed: 0, lastCheck: Date.now() });
  saveKeys(store);
  return store[store.length - 1];
}

const liveCount = () => loadKeys().filter((k) => k.status === 'live').length;

async function main() {
  const only = process.argv.includes('--count') ? Number(process.argv[process.argv.indexOf('--count') + 1]) : TARGET;
  let made = 0;
  console.log(`minting until ${only} live keys exist (currently ${liveCount()})`);
  while (liveCount() < only) {
    const rec = await mintOne();
    if (rec) { made++; console.log(`[${liveCount()}/${only}] OK ${rec.username} key=${rec.key.slice(0, 12)}… bal=${rec.tokens}`); }
    else console.log('  account failed, moving on');
    await sleep(rand(GAP_MIN, GAP_MAX) * 1000);
  }
  console.log(`done — ${made} minted, ${liveCount()} live`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
```

## 5. `prune-opencode.mjs`

```js
#!/usr/bin/env node
/**
 * Keeps exactly ONE dahl credential in opencode and deletes every other one.
 * opencode 1: rewrites auth.json (backed up, mode 0600).
 * opencode 2: drives `opencode auth logout <id>` for every dahl account but one.
 * Other providers are never touched.  --dry previews, changes nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KEEP = process.env.OPENCODE_KEEP_KEY || 'dahl-rotator';
const DRY = process.argv.includes('--dry');
const log = (...a) => console.log(...a);
const run = (args) => execFileSync('opencode', args, { encoding: 'utf8', timeout: 30_000, shell: process.platform === 'win32' }).trim();

function dataDir() {
  try {
    const p = run(['debug', 'paths', 'data']);
    if (p) return p;
  } catch {}
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'opencode');
}

/** opencode 1 — auth.json. */
function pruneAuthJson() {
  const dir = dataDir();
  const file = path.join(dir, 'auth.json');
  if (!fs.existsSync(file)) return null;

  let jar;
  try { jar = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { log(`auth.json unreadable: ${e.message}`); return 0; }

  const dahlKeys = Object.keys(jar).filter((k) => /^dahl/i.test(k));
  if (!dahlKeys.length) return 0;

  const keep = dahlKeys.includes('dahl') ? 'dahl' : dahlKeys[dahlKeys.length - 1];
  const drop = dahlKeys.filter((k) => k !== keep);

  log(`auth.json: ${dahlKeys.length} dahl credential(s) — keeping "${keep}", dropping ${drop.length}`);
  for (const k of drop) log(`  - ${k}`);

  if (!DRY) {
    const bak = `${file}.bak-${Date.now()}`;
    fs.copyFileSync(file, bak);
    for (const k of drop) delete jar[k];
    jar[keep] = { type: 'api', key: KEEP };
    fs.writeFileSync(file, JSON.stringify(jar, null, 2), { mode: 0o600 });
    log(`  wrote ${file} (backup: ${path.basename(bak)})`);
  }
  return drop.length;
}

/** opencode 2 — accounts live in the DB, managed through the CLI. */
function pruneViaCli() {
  let out;
  try { out = run(['auth', 'list']); } catch { return null; }

  const lines = out.split(/\r?\n/).filter((l) => /dahl/i.test(l));
  if (lines.length < 2) return 0;

  const ids = lines.map((l) => {
    const m = l.match(/([a-z0-9_-]{6,})\s*$/i);
    return m ? m[1] : null;
  }).filter(Boolean);
  if (!ids.length) return 0;

  const keepId = ids[ids.length - 1];
  log(`opencode db: ${ids.length} dahl account(s) — keeping ${keepId}`);
  if (DRY) { log(`  would log out: ${ids.slice(0, -1).join(', ')}`); return ids.length - 1; }

  for (const id of ids.slice(0, -1)) {
    try { run(['auth', 'logout', id]); log(`  logged out ${id}`); }
    catch (e) { log(`  logout ${id} failed: ${e.message}`); }
  }
  try { run(['auth', 'switch', keepId]); } catch {}
  return ids.length - 1;
}

export function pruneOpencode() {
  try {
    const a = pruneAuthJson();
    if (a === null) pruneViaCli();
    return true;
  } catch (e) {
    log(`prune failed: ${e.message}`);
    return false;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) pruneOpencode();
```

## 6. `rotator.mjs`

Two behavioural rules baked in: rotate **only** on `402`/`401`, and on `429 model_concurrency` sleep and retry the **same request on the same key with the same model**.

```js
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
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { pruneOpencode } from './prune-opencode.mjs';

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
      Readable.fromWeb(up.body).pipe(res);
      pollBalance(pick.index, pick.key);
      return;
    }

    const text = await up.text();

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
```

## 7. `run-loop.mjs`

The supervisor. First task gets the full prompt; everything after is a bare `continue` in the same session. Never re-sends the task. Never stops on a capacity stop — it waits it out.

```js
#!/usr/bin/env node
/**
 * run-loop — drives opencode through tasks.md unattended.
 * Task 1 is sent in full; every later run is `--continue` only.
 * Quota / capacity stops -> wait and retry the same task. Hard failures -> 3 tries, BLOCKED, next.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const DIR = path.resolve(arg('dir', '.'));
const MODEL = arg('model', 'dahl/zai-org/GLM-5.3');
const TASKS = path.join(DIR, 'tasks.md');
const STATE = path.join(DIR, 'STATE.md');
const LOG = path.join(DIR, 'run.log');
const MAX_WAITS = Number(arg('max-waits', 6));
const WAIT_MIN = Number(arg('quota-wait-min', 30));
const MAX_TRIES = Number(arg('tries', 3));
const QUOTA = /429|model_concurrency|wait for the paid|rate.?limit|quota|too many requests|overloaded|capacity/i;

const log = (m) => {
  const line = `[${new Date().toISOString()}] ${m}`;
  console.log(line);
  fs.appendFileSync(LOG, line + '\n');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readTasks = () => fs.readFileSync(TASKS, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
const mark = (t, tag) => fs.appendFileSync(STATE, `- [${tag}] ${t}\n`);

function run(task, first) {
  const args = ['run', '-m', MODEL];
  if (!first) args.push('--continue');
  else args.push(task);
  log(`opencode ${args.join(' ').slice(0, 160)}`);
  const r = spawnSync('opencode', args, { cwd: DIR, encoding: 'utf8', shell: process.platform === 'win32', timeout: 4 * 3600_000 });
  return { code: r.status ?? 1, out: `${r.stdout || ''}\n${r.stderr || ''}` };
}

async function main() {
  if (!fs.existsSync(TASKS)) { console.error('no tasks.md'); process.exit(1); }
  if (!fs.existsSync(STATE)) fs.writeFileSync(STATE, '# run state\n\n');
  let first = true;
  for (const task of readTasks()) {
    let tries = 0, waits = 0;
    for (;;) {
      const { code, out } = run(task, first);
      first = false;
      if (code === 0) { log(`OK ${task.slice(0, 60)}`); mark(task, 'x'); break; }
      if (QUOTA.test(out)) {
        waits++;
        if (waits > MAX_WAITS) { log(`quota cap for "${task.slice(0, 40)}" — BLOCKED`); mark(task, ' '); break; }
        log(`quota stop (${waits}/${MAX_WAITS}) — waiting ${WAIT_MIN}m then continuing`);
        await sleep(WAIT_MIN * 60_000);
        continue;
      }
      tries++;
      if (tries >= MAX_TRIES) { log(`failed ${tries}x — BLOCKED "${task.slice(0, 40)}"`); mark(task, ' '); break; }
      log(`error (try ${tries}/${MAX_TRIES}) — retrying in 30s`);
      await sleep(30_000);
    }
  }
  log('queue drained');
}
main();
```

## 8. `opencode.json`

Write to `%USERPROFILE%\.config\opencode\opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "dahl": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Dahl",
      "options": {
        "baseURL": "http://127.0.0.1:8787/v1",
        "apiKey": "dahl-rotator"
      },
      "models": {
        "zai-org/GLM-5.3": { "name": "GLM 5.3" },
        "zai-org/GLM-5.3-Flash": { "name": "GLM 5.3 Flash" }
      }
    }
  }
}
```

`dahl-rotator` is a marker, not a key. It is what survives pruning so it is obvious no real key sits in `auth.json`.

## 9. Requirement coverage

The original ten-step browser flow, mapped:

| Step | Where it lives |
|---|---|
| 1. open the account page | no browser |
| 2. create an account | `POST /v1/auth/signup` in `mint.mjs` |
| 3. robot check | not needed, signup has none |
| 4. save fingerprint + key | `accounts.json`, written before anything else |
| 5. revoke the existing key | `GET /v1/account/keys` + `DELETE` loop |
| 6. create a new one | fallback branch if signup returns no key |
| 7. copy the key | `api_key.token` from the signup response |
| 8. allocate all 100M | `POST /v1/account/allocate`, `amount = pool` |
| 9. save | appended to `keys.json`, GLM-verified first |
| 10. clear cookies, repeat | every mint is a fresh request context |

Operational asks:

| Ask | Where |
|---|---|
| ~20 keys | `DAHL_TARGET=20` |
| switch when one is exhausted or short | `active()` + `retire()` on `402`, plus balance polling under `ROTATOR_LOW_TOKENS` |
| delete every other opencode key, keep the live one | `prune-opencode.mjs`, called at boot and after every rotation |
| continue after errors, don't die | `run-loop.mjs`, 3 tries then BLOCKED then next |
| continue on the "wait for the paid ones" message | rotator backoff loop, then supervisor wait-and-retry |
| no fallbacks, GLM only | capacity path never swaps model; config lists GLM only |
| first run full task, then just `continue` | `run-loop.mjs` `first` flag |

## 10. `tasks.md` and `STATE.md`

`tasks.md` — one task per line, `#` for comments:

```
# dahl-keypool tasks
Implement mint.mjs exactly as written in the build spec
Implement prune-opencode.mjs exactly as written
Implement rotator.mjs exactly as written
Implement run-loop.mjs exactly as written
Create opencode.json at the user config path from the spec
Run node --check on all four .mjs files and fix any syntax error
```

`STATE.md` — created empty by `run-loop.mjs`; the loop appends `- [x] <task>` or `- [ ] <task>`.

## 11. Runbook

```powershell
node --check mint.mjs; node --check rotator.mjs; node --check prune-opencode.mjs; node --check run-loop.mjs
'[]' | Set-Content keys.json
node prune-opencode.mjs --dry
node rotator.mjs                                              # terminal 1, leave running
opencode                                                      # terminal 2, confirm GLM 5.3 answers
node run-loop.mjs --dir . --model "dahl/zai-org/GLM-5.3"      # terminal 3
```

Adding keys by hand, one per line, optional label after a tab:

```
dahl_abc123...	acct-01
dahl_def456...
```

Picked up within two seconds, balance-checked, pooled. Rejects land in `keys.rejected.txt` with timestamp and reason.

Optional minting:

```powershell
$env:DAHL_TARGET=20; node mint.mjs
```

## 12. Acceptance checks

- `GET http://127.0.0.1:8787/status` returns JSON with `live` and per-key balances
- pasting a malformed line writes a `keys.rejected.txt` entry and the rotator keeps running
- pasting a valid key raises `live` by one within 2 s
- `node prune-opencode.mjs --dry` lists removals and changes nothing
- a `402` retires exactly one key and the next request uses the next one
- a `429 model_concurrency` logs a sleep and retries without changing `X-Rotator-Key`
- `run-loop.mjs` sends the task on run 1 and only `--continue` after that
- killing opencode mid-task: the loop retries, then moves on

## 13. Endpoints and env

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/status` | active key, live count, balances |
| `POST` | `/ingest` | force an inbox read |
| `POST` | `/prune` | force a prune |
| `GET` | `/v1/models` | passthrough |

| Variable | Default | Meaning |
|---|---|---|
| `ROTATOR_PORT` | `8787` | listen port, bound to 127.0.0.1 |
| `ROTATOR_LOW_TOKENS` | `100000` | retire below this |
| `ROTATOR_HEARTBEAT_H` | `36` | idle hours before a keepalive |
| `ROTATOR_CAPACITY_RETRIES` | `8` | 429 backoff passes before handing back |
| `OPENCODE_PRUNE` | `1` | `0` disables pruning |
| `OPENCODE_KEEP_KEY` | `dahl-rotator` | value written to the survivor |
| `DAHL_MODEL` | `zai-org/GLM-5.3-Flash` | heartbeat + verify model |
| `DAHL_TARGET` | `20` | mint target |
| `DAHL_GAP_MIN` / `MAX` | `6` / `18` | seconds between mints |

## 14. Upstream handling

| Upstream | Rotator |
|---|---|
| `402` exhausted | retire key, next key |
| `402` needs at least N | retire key, next key |
| `401` invalid | retire key, next key |
| `429 model_concurrency` | sleep 45–90 s, retry same request same key, up to 8, then return 429 |
| `400` / `404` | return verbatim, key stays active |
| `5xx` / transport drop | same key, short backoff, 40 passes |
| balance under 100k | retired before it can 402 |

## 15. Notes

- **7-day burn.** Grants die after a week idle. The hourly sweep pings anything idle past 36 h. Keys never pasted in are invisible to the sweep.
- **Signup limits are per IP.** Without `proxies.txt` you will hit cooldowns around key 4–6. With it, each attempt rotates exit.
- **Removed is not revoked.** Dropping a credential from opencode does not revoke it at Dahl; retirement is local routing only.
- **Never exposed.** The rotator binds to loopback and holds the real keys; opencode only ever sees the marker.
- **Recovery.** `accounts.json` holds username + fingerprint; `POST /v1/auth/signin {"fingerprint"}` restores an account from anywhere.
- **opencode version drift.** If `auth list` output shape changes, fix the regex in `pruneViaCli()` and re-run with `--dry`.

## 16. Definition of done

All fourteen files exist, all four `.mjs` files pass `node --check`, `prune-opencode.mjs --dry` runs clean, the rotator answers on `/status`, and every line in §12 is verified. Then append anything you had to decide to `NOTES.md` and stop.