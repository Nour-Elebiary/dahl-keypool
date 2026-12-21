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
  try { out = run(['auth', 'list', '--format', 'json']); } catch { return null; }

  // opencode 2: [{ id, name, connections: [{ type: 'credential', id, label }] }]
  let ids = [];
  try {
    for (const p of JSON.parse(out) ?? []) {
      if (!/^dahl/i.test(p?.id || p?.name || '')) continue;
      for (const c of p.connections ?? []) if (c?.type === 'credential' && c.id) ids.push(c.id);
    }
  } catch {
    // opencode 1: table output, one dahl row per account, id last on the line
    try { out = run(['auth', 'list']); } catch { return null; }
    ids = out.split(/\r?\n/).filter((l) => /dahl/i.test(l)).map((l) => {
      const m = l.match(/([a-z0-9_-]{6,})\s*$/i);
      return m ? m[1] : null;
    }).filter(Boolean);
  }
  if (ids.length < 2) return 0;

  const keepId = ids[ids.length - 1];
  log(`opencode db: ${ids.length} dahl account(s) — keeping ${keepId}`);
  if (DRY) { log(`  would log out: ${ids.slice(0, -1).join(', ')}`); return ids.length - 1; }

  const act = (verb, id) => {
    try { run(['auth', verb, 'dahl', id]); return true; }
    catch { try { run(['auth', verb, id]); return true; } catch (e) { log(`  ${verb} ${id} failed: ${e.message}`); return false; } }
  };
  for (const id of ids.slice(0, -1)) if (act('logout', id)) log(`  logged out ${id}`);
  act('switch', keepId);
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

