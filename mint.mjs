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
