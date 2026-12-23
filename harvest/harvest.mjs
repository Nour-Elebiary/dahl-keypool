#!/usr/bin/env node
// Automated key acquisition for the Dahl rotator. Anonymous route:
// POST /tokens needs no auth and carries the same grant as a signup.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireNodeRuntime, ensureUndiciPackage } from "../ensure-deps.mjs";

requireNodeRuntime();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROTATOR_DIR || path.resolve(HERE, "..");
const BASE = "https://inference.dahl.global";
const INBOX = path.join(ROOT, "keys.incoming.txt");
const REJECTED = path.join(ROOT, "keys.rejected.txt");
const STATE = path.join(ROOT, "harvest-state.json");
const PORT = process.env.ROTATOR_PORT || 8787;
const PROXIES = process.env.HARVEST_PROXIES || path.join(ROOT, "proxies.txt");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const flag = (n) => process.argv.includes(`--${n}`);
const TARGET = Number(arg("target", 5));
const MAX_MINUTES = Number(arg("max-minutes", 30));
const GAP = Number(arg("gap", 20));
const JITTER = Number(arg("jitter", 8));
const MAX_TRIES = Number(arg("tries", 4));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const reject = (reason, line) =>
  fs.appendFileSync(REJECTED, `${new Date().toISOString()}\t${reason}\t${line}\n`);

let proxies = [];
try {
  proxies = fs.readFileSync(PROXIES, "utf8").split(/\r?\n/)
    .map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
} catch {}
if (!proxies.length) log("no proxies - going direct");
if (proxies.length) {
  try {
    ensureUndiciPackage(ROOT, { required: true });
  } catch (e) {
    log(`dependency error: ${e.message}`);
    process.exit(1);
  }
}

const bad = new Set();
const live = () => proxies.filter((p) => !bad.has(p));

async function withExit(fn) {
  if (!proxies.length) return fn(undefined);
  const pool = live();
  if (!pool.length) throw new Error("all proxies failed");
  const exit = pool[Math.floor(Math.random() * pool.length)];
  const { ProxyAgent } = await import("undici");
  try {
    return await fn(new ProxyAgent(exit));
  } catch (err) {
    if (/ECONN|ETIMEDOUT|EAI_AGAIN|socket|proxy/i.test(String(err))) bad.add(exit);
    throw err;
  }
}

const status = async () => {
  try { return await (await fetch(`http://127.0.0.1:${PORT}/status`)).json(); }
  catch { return null; }
};

async function mintOne() {
  const body = await withExit(async (dispatcher) => {
    const r = await fetch(`${BASE}/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      dispatcher,
    });
    const text = await r.text();
    if (!r.ok) throw Object.assign(new Error(`tokens ${r.status}`), { status: r.status });
    return text;
  });

  let token;
  try {
    const j = JSON.parse(body);
    token = j.token || j.api_key?.token;
  } catch {
    throw new Error(`unparseable body: ${body.slice(0, 120)}`);
  }
  if (!token || !/^dahl_[A-Za-z0-9_-]{8,}$/.test(token)) {
    reject("malformed token", String(body).slice(0, 120));
    throw new Error("malformed token");
  }

  // Independent balance proof: the same call the rotator runs at ingest.
  const check = await withExit((dispatcher) =>
    fetch(`${BASE}/tokens/current`, { headers: { Authorization: `Bearer ${token}` }, dispatcher }));
  if (!check.ok) {
    reject(`balance check ${check.status}`, token);
    throw new Error(`balance check ${check.status}`);
  }
  const bal = Number((await check.json()).available_tokens ?? 0);
  if (bal <= 0) {
    reject("key holds 0 tokens - allocate first", token);
    throw new Error("0 tokens");
  }
  return { token, tokens: bal };
}

if (flag("verify-only")) {
  const keys = JSON.parse(fs.readFileSync(path.join(ROOT, "keys.json"), "utf8"));
  for (const k of keys.filter((x) => x.status === "live")) {
    const r = await fetch(`${BASE}/tokens/current`, {
      headers: { Authorization: `Bearer ${k.key}` },
    }).catch(() => null);
    log(k.label || k.key.slice(0, 14), r ? String(r.status) : "transport");
    await sleep(1200);
  }
  process.exit(0);
}

const started = Date.now();
let made = 0;
const st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { minted: 0 };

log(`target ${TARGET}, gap ${GAP}s +-${JITTER}s, exits ${proxies.length || "direct"}`);

while (made < TARGET && Date.now() - started < MAX_MINUTES * 60_000) {
  const s = await status();
  if (s && s.live >= 40) { log(`pool already has ${s.live} live keys - stopping`); break; }

  let ok = false;
  for (let t = 1; t <= MAX_TRIES && !ok; t++) {
    try {
      const { token, tokens } = await mintOne();
      st.minted++;
      const label = `anon-${String(st.minted).padStart(3, "0")}`;
      fs.appendFileSync(INBOX, `${token}\t${label}\n`);
      fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
      log(`+ ${label} (${tokens.toLocaleString()} tokens)`);
      await fetch(`http://127.0.0.1:${PORT}/ingest`, { method: "POST" }).catch(() => {});
      made++;
      ok = true;
    } catch (err) {
      log(`try ${t}/${MAX_TRIES} failed: ${err.message}`);
      if (err.status === 403 || err.status === 429) await sleep(30_000 * t);
      else if (t < MAX_TRIES) await sleep(5_000 * t);
    }
  }
  if (!ok) { log("batch failed; backing off 2 min"); await sleep(120_000); }
  if (made < TARGET) await sleep((GAP + Math.random() * JITTER) * 1000);
}

log(`done - ${made} new key(s), lifetime minted ${st.minted}`);
