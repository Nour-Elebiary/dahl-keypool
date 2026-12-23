#!/usr/bin/env node
// Browser signup, then API for the rest. The page flow (Dec 2026):
//   /account -> Create account -> username -> Turnstile -> CREATE ACCOUNT
//   -> fingerprint screen -> CONTINUE -> dashboard (one key auto-created)
//   -> GET /v1/account/keys (full token) -> POST /v1/account/allocate
//   -> append to keys.incoming.txt -> POST /ingest on the rotator.
// Headed is the default because the Cloudflare Turnstile widget does not
// clear in headless Chromium. Pass --headless only if that changes.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireNodeRuntime, ensureHarvestDeps } from "../ensure-deps.mjs";

requireNodeRuntime();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROTATOR_DIR || path.resolve(HERE, "..");
const BASE = "https://inference.dahl.global";
const PORT = process.env.ROTATOR_PORT || 8787;
const ACCOUNTS = path.join(ROOT, "accounts.json");
const INBOX = path.join(ROOT, "keys.incoming.txt");
const REJECTED = path.join(ROOT, "keys.rejected.txt");
const GRANT = 100_000_000;

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const COUNT = Number(arg("count", 1));
const HEADED = !process.argv.includes("--headless");
const PAUSE = process.argv.includes("--pause");
const GAP = Number(arg("gap", 20));
const JITTER = Number(arg("jitter", 8));

try {
  await ensureHarvestDeps(ROOT, { browser: true });
} catch (e) {
  console.error(`[deps] ERROR ${e.message}`);
  process.exit(1);
}

let chromium;
try {
  const req = createRequire(path.join(ROOT, "noop.js"));
  const mod = await import(pathToFileURL(req.resolve("patchright")).href);
  chromium = mod.chromium ?? mod.default?.chromium;
} catch {
  try { ({ chromium } = await import("patchright")); }
  catch { ({ chromium } = await import("playwright")); }
}
if (!chromium) { console.error("no patchright/playwright available"); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const reject = (reason, who) =>
  fs.appendFileSync(REJECTED, `${new Date().toISOString()}\t${reason}\t${who}\n`);

const loadAccounts = () => {
  try { return JSON.parse(fs.readFileSync(ACCOUNTS, "utf8")); } catch { return []; }
};
const saveAccounts = (list) => fs.writeFileSync(ACCOUNTS, JSON.stringify(list, null, 2));
const upsertAccount = (rec) => {
  const list = loadAccounts();
  const i = list.findIndex((a) => a.fingerprint === rec.fingerprint);
  if (i >= 0) list[i] = { ...list[i], ...rec }; else list.push(rec);
  saveAccounts(list);
};

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const ADJ = ["swift", "quiet", "amber", "north", "crisp", "pale", "keen", "brisk"];
const NOUN = ["herb", "spice", "seed", "leaf", "pod", "clove", "mint", "thyme"];
const newName = () => `${pick(ADJ)}_${pick(NOUN)}_${Math.floor(Math.random() * 9000 + 1000)}`;

const browser = await chromium.launch({
  headless: !HEADED,
  channel: process.env.SIGNUP_CHANNEL || "chromium",
});

let made = 0;
for (let i = 0; i < COUNT; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
  const page = await ctx.newPage();
  const username = newName();
  let rec = null;

  try {
    await page.goto(`${BASE}/account`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.locator("#signin-fingerprint, #signup-username").first()
      .waitFor({ state: "visible", timeout: 45_000 }).catch(() => {});

    // Landing shows the sign-in form; open the signup form from it.
    if (await page.locator("#signin-fingerprint").isVisible().catch(() => false)) {
      await page.getByRole("button", { name: /create account/i }).first().click();
    }
    await page.locator("#signup-username").waitFor({ state: "visible", timeout: 30_000 });
    await page.locator("#signup-username").fill(username);

    // Cloudflare Turnstile must issue a token before the submit button is enabled.
    await page.waitForFunction(() => {
      const i = document.querySelector('input[name="cf-turnstile-response"]');
      return !!i && i.value.length > 0;
    }, null, { timeout: 60_000 }).catch(() => {
      throw new Error("turnstile did not clear (run headed, not --headless)");
    });
    if (PAUSE) await page.pause();

    const visibleCreate = page.getByRole("button", { name: /^\s*create account\s*$/i });
    const n = await visibleCreate.count();
    let clicked = false;
    for (let k = n - 1; k >= 0; k--) {
      if (await visibleCreate.nth(k).isVisible().catch(() => false)) {
        await visibleCreate.nth(k).click();
        clicked = true;
        break;
      }
    }
    if (!clicked) throw new Error("create account submit button not found");

    // Fingerprint screen: "Save your fingerprint" + 32-char code + checkbox.
    await page.getByText(/save your fingerprint/i).first()
      .waitFor({ state: "visible", timeout: 45_000 });
    let fingerprint = null;
    for (const t of await page.locator("code, [data-fingerprint], .fingerprint").allInnerTexts()) {
      const m = (t || "").trim().match(/^[A-Za-z0-9]{32}$/);
      if (m) { fingerprint = m[0]; break; }
    }
    if (!fingerprint) {
      const m = (await page.locator("body").innerText()).match(/\b[A-Za-z0-9]{32}\b/);
      if (m) fingerprint = m[0];
    }
    if (!fingerprint) throw new Error("fingerprint not found on save screen");
    rec = { username, fingerprint, keyId: null, key: null, createdAt: new Date().toISOString() };
    upsertAccount(rec);

    await page.locator('input[type="checkbox"]').first().check({ timeout: 10_000 }).catch(() => {});
    await page.getByRole("button", { name: /^\s*continue\s*$/i }).first().click({ timeout: 15_000 });

    // Dashboard: wait until the account keys call succeeds.
    await page.getByRole("button", { name: /create new key/i }).first()
      .waitFor({ state: "visible", timeout: 45_000 });

    const keys = await page.evaluate(async () =>
      (await fetch("/v1/account/keys", { credentials: "include" })).json());
    let key = (keys?.keys || []).find((k) => Number(k.available_tokens) > 0) ||
              (keys?.keys || [])[0] || null;
    if (!key?.id) throw new Error("no key listed on new account");

    if (Number(key.available_tokens) <= 0) {
      const alloc = await page.evaluate(async ({ id, amount }) => {
        const r = await fetch("/v1/account/allocate", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key_id: id, amount }),
        });
        return { status: r.status, body: await r.text() };
      }, { id: key.id, amount: GRANT });
      if (alloc.status < 200 || alloc.status >= 300) {
        throw new Error(`allocate ${alloc.status}`);
      }
      const fresh = await page.evaluate(async () =>
        (await fetch("/v1/account/keys", { credentials: "include" })).json());
      key = (fresh?.keys || []).find((k) => k.id === key.id) || key;
    }

    const token = key.token;
    if (!token || !/^dahl_[A-Za-z0-9_-]{8,}$/.test(token)) throw new Error("bad key token");

    // Independent balance proof (same check the rotator runs at ingest).
    const proof = await fetch(`${BASE}/tokens/current`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.ok ? r.json() : null).catch(() => null);
    if (!proof || Number(proof.available_tokens ?? 0) <= 0) {
      throw new Error("0 tokens after allocate");
    }

    rec = { ...rec, keyId: key.id, key: token };
    upsertAccount(rec);
    fs.appendFileSync(INBOX, `${token}\tacct-${username}\n`);
    await fetch(`http://127.0.0.1:${PORT}/ingest`, { method: "POST" }).catch(() => {});
    log(`+ ${username} ok (key id=${key.id}, ${Number(proof.available_tokens).toLocaleString()} tokens)`);
    made++;
  } catch (err) {
    log(`- ${username} failed: ${err.message}`);
    reject(`signup: ${err.message}`, rec?.fingerprint ? `${username} fp=${rec.fingerprint}` : username);
  } finally {
    await ctx.close();
  }
  if (i < COUNT - 1) await sleep((GAP + Math.random() * JITTER) * 1000);
}

await browser.close();
log(`done - ${made}/${COUNT} account(s) added`);
if (made < COUNT) process.exitCode = 1;
