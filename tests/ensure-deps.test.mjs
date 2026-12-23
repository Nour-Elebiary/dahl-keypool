import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MIN_NODE_MAJOR,
  activeProxyLines,
  dependencyStatus,
  ensureUndiciPackage,
  nodeVersionSatisfies,
  packageInfo,
  patchrightPresent,
  resolveKitRoot,
  statusOk,
} from '../ensure-deps.mjs';

function tempKit() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dahl-deps-'));
}
function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}
function writePackage(root, name, pkg = { version: '1.0.0' }) {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
}
function writePatchright(root) {
  writePackage(root, 'patchright', { version: '1.66.1' });
  fs.writeFileSync(path.join(root, 'node_modules', 'patchright', 'cli.js'), '// cli');
  writePackage(root, 'patchright-core', { version: '1.66.1' });
}

test('node version gate requires >= 20', () => {
  assert.equal(MIN_NODE_MAJOR, 20);
  assert.equal(nodeVersionSatisfies('20.0.0'), true);
  assert.equal(nodeVersionSatisfies('v20.11.1'), true);
  assert.equal(nodeVersionSatisfies('26.7.0'), true);
  assert.equal(nodeVersionSatisfies('19.9.9'), false);
  assert.equal(nodeVersionSatisfies(''), false);
  assert.equal(nodeVersionSatisfies('not-a-version'), false);
});

test('proxy lines ignore blanks and comments', () => {
  assert.deepEqual(activeProxyLines(''), []);
  assert.deepEqual(activeProxyLines('  # comment\n\nhttp://a:1\n  socks5://b:2  \n#x'), [
    'http://a:1',
    'socks5://b:2',
  ]);
});

test('packageInfo and patchrightPresent detect installed files', () => {
  const root = tempKit();
  try {
    assert.equal(packageInfo(root, 'patchright').present, false);
    assert.equal(patchrightPresent(root), false);
    writePatchright(root);
    assert.equal(packageInfo(root, 'patchright').version, '1.66.1');
    assert.equal(patchrightPresent(root), true);
    fs.rmSync(path.join(root, 'node_modules', 'patchright-core'), { recursive: true, force: true });
    assert.equal(patchrightPresent(root), false);
  } finally {
    cleanup(root);
  }
});

test('resolveKitRoot falls back to module root when preferred lacks package.json', () => {
  const root = tempKit();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    assert.equal(resolveKitRoot(root), root);
    const missing = path.join(root, 'missing');
    assert.notEqual(resolveKitRoot(missing), missing);
  } finally {
    cleanup(root);
  }
});

test('undici is only required when proxies.txt has entries', () => {
  const root = tempKit();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    assert.equal(ensureUndiciPackage(root, { checkOnly: true }), true);
    fs.writeFileSync(path.join(root, 'proxies.txt'), '# none yet\n');
    assert.equal(ensureUndiciPackage(root, { checkOnly: true }), true);
    fs.writeFileSync(path.join(root, 'proxies.txt'), '# entries\nhttp://127.0.0.1:8080\n');
    assert.equal(ensureUndiciPackage(root, { checkOnly: true }), false);
    writePackage(root, 'undici', { version: '7.0.0' });
    assert.equal(ensureUndiciPackage(root, { checkOnly: true }), true);
  } finally {
    cleanup(root);
  }
});

test('dependencyStatus reports harvest requirements without installing anything', async () => {
  const root = tempKit();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    writePatchright(root);

    let st = await dependencyStatus(root, { role: 'harvest', browser: false, nodeVersion: '20.0.0' });
    assert.equal(st.node.ok, true);
    assert.equal(st.patchright.ok, true);
    assert.equal(st.undici.required, false);
    assert.equal(st.browser, undefined);
    assert.equal(statusOk(st), true);

    fs.writeFileSync(path.join(root, 'proxies.txt'), 'http://127.0.0.1:8080\n');
    st = await dependencyStatus(root, { role: 'harvest', browser: false, nodeVersion: '20.0.0' });
    assert.equal(st.undici.required, true);
    assert.equal(st.undici.ok, false);
    assert.equal(statusOk(st), false);

    st = await dependencyStatus(root, { role: 'rotator', browser: true, nodeVersion: '18.0.0' });
    assert.equal(st.node.ok, false);
    assert.equal(st.patchright, undefined);
    assert.equal(st.browser, undefined);
    assert.equal(statusOk(st), false);
  } finally {
    cleanup(root);
  }
});
