# harvest: automatic key supply for the rotator

Self-contained: it only talks to the Dahl signup route and the rotator's
`/status` + `/ingest`. It has no dependency on any project repo or coding agent,
so it can be run, scheduled, or ignored on its own.

Two routes to new pool keys. Both end in `keys.incoming.txt` / the rotator's
`POST /ingest`, where the rotator's own `/tokens/current` check verifies each
one, so a bad key never reaches the pool.

| Route | Command | Use when |
|---|---|---|
| Anonymous (`POST /tokens`, no browser) | `node harvest.mjs --target 5` | Default in theory, but Dahl now answers `403` to scripted `POST /tokens` (Dec 2026). Not usable. |
| Browser signup (recoverable) | `node signup.mjs --count 1` | **Working route.** Headed Chromium through Cloudflare Turnstile; allocates the 100M free grant and ingests the key. |

`run-harvest.ps1 -Accounts` supervises the browser route: it reads `/status`,
keeps `-MinLive` keys alive, stops at `-MaxLive`, and gives up after 3 failed
batches. Add `-Once` to run one top-up round and exit. Run it from any
directory:

```powershell
powershell -ExecutionPolicy Bypass -File D:\Rotator\new\harvest\run-harvest.ps1 -Accounts
```

`signup.mjs` resolves `patchright` from `D:\Rotator\new\node_modules`
(installed with `npm i patchright` and `npx patchright install chromium` in
the rotator root) and saves each account's username/fingerprint/key in
`D:\Rotator\new\accounts.json` so an account can be signed into again later.
That file and `keys.incoming.txt` are secrets and are gitignored — never
commit them.

Environment overrides: `ROTATOR_DIR` (default `D:\Rotator\new`),
`ROTATOR_PORT` (default `8787`).

## Facts that drive the design

- Sign-up is **browser-only** with a Cloudflare Turnstile widget; it does not
  clear in headless Chromium, so the signup browser is headed by default
  (`--headed` is accepted but a no-op; `--pause` pauses after Turnstile).
- Page flow: `/account` -> Create account -> `#signup-username` -> Turnstile ->
  CREATE ACCOUNT -> fingerprint screen (checkbox + CONTINUE) -> dashboard.
- The new account's auto-created key starts at 0 tokens; the script allocates
  the pool with `POST /v1/account/allocate` (`{key_id, amount}`, 100M) and
  verifies with `GET https://inference.dahl.global/tokens/current`.
- The grant lives on the **account**. One account = one key. A second key on
  the same account starts at 0 and shares its concurrency.
- Limits: 50 active keys per account, 30 new keys per hour.
- Free tokens burn after 7 days without a request.

## Selectors

Kept in `selectors.json` for reference; the current page uses stable ids
(`#signin-fingerprint`, `#signup-username`) so the script mostly avoids
selector fragility.
