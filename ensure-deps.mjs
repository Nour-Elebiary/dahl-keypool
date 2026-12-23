#!/usr/bin/env node
/**
 * First-layer dependency checks for the Dahl kit's Node entrypoints.
 *
 * Shared by ensure-deps.ps1 (used by run-rotator.ps1 and
 * harvest/run-harvest.ps1) and by direct `node ...` runs (rotator.mjs,
 * harvest/harvest.mjs, harvest/signup.mjs). Detects missing npm packages and
 * the patchright browser, and installs them automatically. Never touches
 * keys.json, accounts.json, proxies.txt or any other secret.
 *
 * CLI: node ensure-deps.mjs --role rotator|harvest|all [--browser] [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MIN_NODE_MAJOR = 20;
const MODULE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const log = (msg) => console.log(`[deps] ${msg}`);

export function nodeMajor(version = process.versions.node) {
  const m = String(version ?? '').trim().replace(/^v/i, '').match(/^(\d+)/);
  return m ? Number(m[1]) : NaN;
}

export function nodeVersionSatisfies(version = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const major = nodeMajor(version);
  return Number.isFinite(major) && major >= minMajor;
}

export function requireNodeRuntime(version = process.versions.node) {
  if (nodeVersionSatisfies(version)) return;
  console.error(
    `[deps] ERROR Node.js >= ${MIN_NODE_MAJOR} is required (found ${version || 'unknown'}). ` +
      'Run run-rotator.ps1 or harvest\\run-harvest.ps1 once to auto-install Node.js LTS, ' +
      `or install Node.js >= ${MIN_NODE_MAJOR} manually.`,
  );
  process.exit(1);
}

export function activeProxyLines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'));
}

export function readProxyLines(root) {
  try {
    return activeProxyLines(fs.readFileSync(path.join(root, 'proxies.txt'), 'utf8'));
  } catch {
    return [];
  }
}

export function resolveKitRoot(preferred) {
  if (preferred) {
    try {
      if (fs.existsSync(path.join(preferred, 'package.json'))) return preferred;
    } catch {}
  }
  return MODULE_ROOT;
}

export function packageInfo(root, name) {
  try {
    const dir = path.join(root, 'node_modules', ...name.split('/'));
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return { present: true, version: pkg.version || null, dir };
  } catch {
    return { present: false, version: null, dir: null };
  }
}

export function patchrightPresent(root) {
  const pkg = packageInfo(root, 'patchright');
  const core = packageInfo(root, 'patchright-core');
  const cli = fs.existsSync(path.join(root, 'node_modules', 'patchright', 'cli.js'));
  return pkg.present && core.present && cli;
}

async function loadChromium(root) {
  const req = createRequire(path.join(root, 'noop.js'));
  const mod = await import(pathToFileURL(req.resolve('patchright')).href);
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) throw new Error('patchright did not export chromium');
  return chromium;
}

export async function browserExecutable(root) {
  try {
    const chromium = await loadChromium(root);
    const exe = chromium.executablePath();
    if (!exe) return { present: false, path: null };
    return { present: fs.existsSync(exe), path: exe };
  } catch (e) {
    return { present: false, path: null, error: e.message };
  }
}

function npmCommand() {
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return { cmd: process.execPath, args: [cli], shell: false };
  return {
    cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    args: [],
    shell: process.platform === 'win32',
  };
}

function runNpm(root, args) {
  const npm = npmCommand();
  const r = spawnSync(npm.cmd, [...npm.args, ...args], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: npm.shell,
  });
  return r.status ?? 1;
}

export function ensurePatchrightPackage(root, { checkOnly = false } = {}) {
  const kitRoot = resolveKitRoot(root);
  if (patchrightPresent(kitRoot)) {
    log(`patchright ${packageInfo(kitRoot, 'patchright').version}: OK`);
    return true;
  }
  if (checkOnly) {
    log('patchright: MISSING');
    return false;
  }
  if (!fs.existsSync(path.join(kitRoot, 'package.json'))) {
    throw new Error(`package.json not found in ${kitRoot}`);
  }
  log('patchright: MISSING - installing npm dependencies...');
  const hasLock = fs.existsSync(path.join(kitRoot, 'package-lock.json'));
  let code = runNpm(kitRoot, hasLock ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund']);
  if (code !== 0 && hasLock) {
    log(`npm ci failed (exit ${code}) - retrying with npm install...`);
    code = runNpm(kitRoot, ['install', '--no-audit', '--no-fund']);
  }
  if (!patchrightPresent(kitRoot)) {
    throw new Error(`could not install patchright (npm exit ${code}); run "npm install" in ${kitRoot}`);
  }
  log(`patchright ${packageInfo(kitRoot, 'patchright').version}: installed`);
  return true;
}

export function ensureUndiciPackage(root, { checkOnly = false, required } = {}) {
  const kitRoot = resolveKitRoot(root);
  const need = required === undefined ? readProxyLines(kitRoot).length > 0 : !!required;
  if (!need) return true;
  const undici = packageInfo(kitRoot, 'undici');
  if (undici.present) {
    log(`undici${undici.version ? ' ' + undici.version : ''}: OK`);
    return true;
  }
  if (checkOnly) {
    log('undici: MISSING (proxies configured)');
    return false;
  }
  if (!fs.existsSync(path.join(kitRoot, 'package.json'))) {
    throw new Error(`package.json not found in ${kitRoot}`);
  }
  log('undici: MISSING (proxies configured) - installing...');
  const code = runNpm(kitRoot, ['install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', 'undici']);
  const installed = packageInfo(kitRoot, 'undici');
  if (!installed.present) {
    throw new Error(`could not install undici (npm exit ${code})`);
  }
  log(`undici${installed.version ? ' ' + installed.version : ''}: installed`);
  return true;
}

export async function ensurePatchrightBrowser(root, { checkOnly = false } = {}) {
  const kitRoot = resolveKitRoot(root);
  if (!patchrightPresent(kitRoot)) {
    if (checkOnly) {
      log('chromium (patchright): MISSING (patchright package not installed)');
      return false;
    }
    ensurePatchrightPackage(kitRoot);
  }
  const before = await browserExecutable(kitRoot);
  if (before.present) {
    log(`chromium (patchright): OK (${before.path})`);
    return true;
  }
  if (checkOnly) {
    log(`chromium (patchright): MISSING (${before.path || before.error || 'not installed'})`);
    return false;
  }
  log('chromium (patchright): MISSING - installing browser (this can take a few minutes)...');
  const cli = path.join(kitRoot, 'node_modules', 'patchright', 'cli.js');
  const r = spawnSync(process.execPath, [cli, 'install', 'chromium', '--no-progress'], {
    cwd: kitRoot,
    stdio: 'inherit',
    env: process.env,
  });
  const after = await browserExecutable(kitRoot);
  if (!after.present) {
    throw new Error(
      `could not install patchright chromium (exit ${r.status ?? 'unknown'})` +
        (after.path ? `; expected ${after.path}` : ''),
    );
  }
  log(`chromium (patchright): installed (${after.path})`);
  return true;
}

export async function ensureHarvestDeps(root, { browser = false, checkOnly = false } = {}) {
  requireNodeRuntime();
  const kitRoot = resolveKitRoot(root);
  let ok = true;
  ok = ensurePatchrightPackage(kitRoot, { checkOnly }) && ok;
  ok = ensureUndiciPackage(kitRoot, { checkOnly }) && ok;
  if (browser) ok = (await ensurePatchrightBrowser(kitRoot, { checkOnly })) && ok;
  return ok;
}

export async function dependencyStatus(root, { role = 'all', browser = false, nodeVersion = process.versions.node } = {}) {
  const kitRoot = resolveKitRoot(root);
  const st = {
    role,
    kitRoot,
    node: { ok: nodeVersionSatisfies(nodeVersion), version: nodeVersion, minMajor: MIN_NODE_MAJOR },
  };
  const harvest = role === 'harvest' || role === 'all';
  if (harvest) {
    const patch = packageInfo(kitRoot, 'patchright');
    const core = packageInfo(kitRoot, 'patchright-core');
    const cli = fs.existsSync(path.join(kitRoot, 'node_modules', 'patchright', 'cli.js'));
    st.patchright = { required: true, ok: patch.present && core.present && cli, version: patch.version };
    const proxies = readProxyLines(kitRoot);
    const undici = packageInfo(kitRoot, 'undici');
    st.undici = {
      required: proxies.length > 0,
      ok: proxies.length === 0 || undici.present,
      version: undici.version,
      proxies: proxies.length,
    };
    if (browser) {
      const exe = st.patchright.ok ? await browserExecutable(kitRoot) : { present: false, path: null };
      st.browser = { required: true, ok: exe.present, path: exe.path };
    }
  }
  return st;
}

export function statusOk(st) {
  if (!st.node.ok) return false;
  if (st.patchright && !st.patchright.ok) return false;
  if (st.undici && !st.undici.ok) return false;
  if (st.browser && !st.browser.ok) return false;
  return true;
}

function printStatus(st, { showNode = true } = {}) {
  if (showNode) {
    log(`node v${st.node.version} (min ${st.node.minMajor}): ${st.node.ok ? 'OK' : 'MISSING'}`);
  }
  if (st.patchright) {
    log(`patchright${st.patchright.version ? ' ' + st.patchright.version : ''}: ${st.patchright.ok ? 'OK' : 'MISSING'}`);
  }
  if (st.undici) {
    if (!st.undici.required) log('undici: not needed (no proxies configured)');
    else log(`undici${st.undici.version ? ' ' + st.undici.version : ''}: ${st.undici.ok ? 'OK' : 'MISSING'}`);
  }
  if (st.browser) {
    const extra = st.browser.ok && st.browser.path ? ` (${st.browser.path})` : '';
    log(`chromium (patchright): ${st.browser.ok ? `OK${extra}` : 'MISSING'}`);
  }
}

function parseCli(argv) {
  const opts = { role: 'all', browser: false, check: false, showNode: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--role') opts.role = argv[++i] || 'all';
    else if (a.startsWith('--role=')) opts.role = a.slice('--role='.length);
    else if (a === '--browser') opts.browser = true;
    else if (a === '--check' || a === '--check-only') opts.check = true;
    else if (a === '--no-node-report') opts.showNode = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!['rotator', 'harvest', 'all'].includes(opts.role)) throw new Error(`unknown role: ${opts.role}`);
  return opts;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    console.log('usage: node ensure-deps.mjs [--role rotator|harvest|all] [--browser] [--check]');
    return;
  }
  if (opts.check) {
    const st = await dependencyStatus(MODULE_ROOT, opts);
    printStatus(st, { showNode: opts.showNode });
    if (!statusOk(st)) process.exitCode = 1;
    return;
  }
  requireNodeRuntime();
  if ((opts.role === 'rotator' || opts.role === 'all') && opts.showNode) {
    log(`node v${process.versions.node} (min ${MIN_NODE_MAJOR}): OK`);
  }
  if (opts.role === 'harvest' || opts.role === 'all') {
    const ok = await ensureHarvestDeps(MODULE_ROOT, opts);
    if (!ok) process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`[deps] ERROR ${e.message}`);
    process.exit(1);
  });
}
