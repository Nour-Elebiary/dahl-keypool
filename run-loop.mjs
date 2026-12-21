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
const MODEL = arg('model', 'dahl/zai-org/GLM-5.3-Flash');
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
