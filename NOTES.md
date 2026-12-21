# notes

Decisions and deviations recorded during implementation of `dahl-keypool-BUILD.md`.

## Files shipped

`mint.mjs`, `rotator.mjs`, `run-loop.mjs`, `opencode.json`, `tasks.md`, `NOTES.md`, `README.md`, `.gitignore` are byte-for-byte the spec content.
`prune-opencode.mjs` is the spec content except `pruneViaCli()`, see below.
Seed files: `keys.json` (`[]`), `accounts.json` (`[]`), `keys.incoming.txt` (empty), `keys.rejected.txt` (empty), `proxies.txt` (empty), `STATE.md` (empty — `run-loop.mjs` only writes the `# run state` header if the file is missing, so it was seeded empty to make all files exist).

All four `.mjs` pass `node --check` on Node v26.7.0 (Windows).

## 1. `opencode.json` at the user config path was merged, not replaced

`%USERPROFILE%\.config\opencode\opencode.json` already existed as a 492-line config with 15 providers (nvidia, aion, cohere, gemini, zai, cloudflare, gonka, groq, kilo, llm7, modelscope, openrouter, ovh, siliconflow, dahl) and MCP servers. Writing the §8 file verbatim would have deleted all of them.

- The existing file was backed up to `opencode.json.bak-keypool-<timestamp>` in the same folder.
- Only the `provider.dahl` block was replaced with the §8 block (`baseURL: http://127.0.0.1:8787/v1`, `apiKey: dahl-rotator`, models `zai-org/GLM-5.3` and `zai-org/GLM-5.3-Flash`). The top-level default `model` was left as it was (`nvidia/glm-5.3-flash`).
- The project-local `opencode.json` is the §8 file verbatim.

## 2. `pruneViaCli()` adapted to the installed opencode (v2.6.1), per §15

§15 says to fix the regex in `pruneViaCli()` if `opencode auth list` output shape changes. It has changed:

- `opencode auth list` now prints a table `Dahl    Dahl 21    stored`; the last token on the line is the method (`stored`), not a credential id. The spec's end-of-line regex would extract `stored` as the id.
- `opencode auth list --format json` prints the real structure: `[{ "id": "dahl", "connections": [{ "type": "credential", "id": "cred_…", "label": "Dahl 21", "method": "key" }] }]`.
- `opencode auth logout` / `auth switch` now take `[<target>] [<credential>]`; a single id is read as the integration id.

Change in `prune-opencode.mjs` (everything else in the file is the spec text):

- `pruneViaCli()` runs `opencode auth list --format json`, collects `connections[].id` (type `credential`) from the provider whose `id`/`name` matches `/^dahl/i`, keeps the last one, and logs out the rest. If JSON parsing fails it falls back to the original `auth list` table regex.
- `logout` / `switch` are called as `opencode auth <verb> dahl <credId>`, falling back to the single-arg form.
- Switched the triage to the CLI branch because no `auth.json` exists on this machine (`opencode 2.6.1` stores credentials in its DB).

Verified:
- with a PATH shim reporting 3 dahl credentials: `--dry` listed 2 removals and made no calls; the real run issued `auth logout dahl cred_a`, `auth logout dahl cred_b`, `auth switch dahl cred_c` and nothing else.
- against the real opencode with 1 dahl credential (`Dahl 21`): `node prune-opencode.mjs --dry` exits 0, prints nothing, changes nothing.

## 3. Acceptance checks run, and what could not be run locally

Run:
- `GET http://127.0.0.1:8787/status` → `{ "active": null, "live": 0, "keys": [] }` with no keys in the pool.
- Pasting `garbage line not a key`, `dahl_short`, and `dahl_abcdefgh12345678<TAB>fake-account` into `keys.incoming.txt`: the two malformed lines were rejected as `malformed key`, the well-formed one was balance-checked upstream and rejected with `balance check 401`; all three written to `keys.rejected.txt`, inbox claimed (0 bytes), rotator kept running.
- `run-loop.mjs` against a PATH shim for `opencode`:
  - success path: run 1 = `run -m dahl/zai-org/GLM-5.3 fix the bug`, every later run = `run -m dahl/zai-org/GLM-5.3 --continue` only; `STATE.md` gets `- [x] <task>`.
  - crash path (exit 3): 3 attempts (30 s apart), then `failed 3x — BLOCKED "<task>"`, `- [ ] <task>`, moves to the next task with `--continue`.
  - quota path (output matches `429 model_concurrency`): waits, retries `--continue`, at `--max-waits 2` logs `quota cap ... — BLOCKED`, marks `- [ ]`, moves on. Run with `--quota-wait-min 0` so the test took seconds; default is 30.

Not run against real Dahl (cannot without spending/creating a real account):
- `mint.mjs` — would create real accounts on dahl.global. Its dependencies are the same ones exercised by `rotator.mjs` ingest.
- `GET /tokens/current` and chat responses from the real upstream are only proven with a stand-in upstream.

Rotator behaviour verified separately against a local stand-in upstream (a copy of `rotator.mjs` with only `BASE` and the two backoff ranges patched; same logic, same file flow). 19/19 checks:
- `402` "needs at least …": key 0 retired as `not enough for request`, client got 200 served by key 1, `X-Rotator-Key: 1`, `/status` showed key 0 dead and `active: 1`.
- `429 model_concurrency` twice then 200: three upstream calls all on the same key, client got 200, `X-Rotator-Key` stayed `1`, sleep logged (`429 capacity — sleeping … (1/8), same key, same model`), no key retired.
- `401`: key retired as `unauthorized`, next key served.
- `400`: status and body returned verbatim, key stayed active.
- Streaming: `text/event-stream` content type and chunked body passed through intact.
- Balance poll after a successful call: tokens updated; key with 50 000 (< `ROTATOR_LOW_TOKENS`) retired as `balance 50000`.
- `/v1/models` passthrough; empty pool → `503` JSON error.

The real rotator smoke test was started with `OPENCODE_PRUNE=0` so it would not rewrite the real opencode credential store, then stopped. `run.log` and `rotator.err.log` from the smoke test were removed; seed files restored.

## 4. Live Dahl verification (real key, 2026-12-18)

A real key was supplied by the user: `dahl_<redacted>` (`acct-01`).

- Upstream `GET /tokens/current` → `200 {"available_tokens":100000000}`.
- Ingest: line `key<TAB>acct-01` in `keys.incoming.txt` → `ingested dahl_JtgiapD… bal=100000000 (1 live)`, `/status` → `{"active":0,"live":1,"keys":[{"i":0,"user":"acct-01","status":"live","tokens":100000000}]}`. The rotator reads `available_tokens` as well as `tokens`/`balance`, so the real balance shape is handled.
- Real requests through the rotator (`POST http://127.0.0.1:8787/v1/chat/completions`, model `MiniMaxAI/MiniMax-M2.7`): non-stream → `200`, `X-Rotator-Key: 0`; `stream: true` → `200 text/event-stream`, 35 `data:` lines ending in `data: [DONE]`. `GET /v1/models` → `200` passthrough.
- Full client path: `opencode run -m dahl/MiniMaxAI/MiniMax-M2.7 "Reply with exactly: dahl-ok"` printed `dahl-ok`, exit 0. opencode retried through two upstream `502`s and two capacity `429`s before succeeding — those are Dahl-side capacity blips, passed through by the rotator and retried by opencode; the key stayed live and the balance poll dropped it from 100 000 000 to 99 999 220.
- `zai-org/GLM-5.3-Flash` was answering `429 {"code":"model_concurrency", "Paid accounts are admitted first…", "Retry-After: 10"}` for the free-tier key while this was tested; the rotator handled it exactly as designed — same key, same model, `429 capacity — sleeping … (n/8)`, no rotation — and would hand the `429` back to the client at the 8th attempt.
- The earlier pasted key `dahl_GSfKx…` is genuinely invalid: upstream returns `401 {"code":"invalid_api_key"}` on `/tokens/current` and on chat.

### Spec vs live provider catalogue (config changed)

`GET /v1/models` offers exactly: `MiniMaxAI/MiniMax-M2.7`, `deepseek-ai/DeepSeek-V4-Flash-0731`, `zai-org/GLM-5.3-Flash`. The spec's `zai-org/GLM-5.3` no longer exists (chat returns `404 model_not_found`). Therefore:

- `D:\Rotator\new\opencode.json` and the `dahl` block of `%USERPROFILE%\.config\opencode\opencode.json` now list only `zai-org/GLM-5.3-Flash` (the only GLM model Dahl still offers). Timestamped backups of the user config were made (`opencode.json.bak-models-*`, `opencode.json.bak-glm-only-*`).
- `run-loop.mjs` default model changed from `dahl/zai-org/GLM-5.3` to `dahl/zai-org/GLM-5.3-Flash` (the spec's other model, still offered). Everything else in that file is unchanged.
- `mint.mjs` cannot work as written any more: `POST /v1/auth/signup` now returns `403 {"code":"browser_required","message":"Sign up at https://inference.dahl.global/account in a browser."}`. Accounts/keys must be created in the browser; the rotator's paste path is the supported way to fill the pool.

## 5. Windows console freeze

`node rotator.mjs` in a PowerShell console can block forever in `console.log` if text is selected in the window (QuickEdit pauses output and stalls Node's event loop; `/status` then times out while the process stays alive). Run it detached instead:

```powershell
Start-Process node -ArgumentList 'rotator.mjs' -WorkingDirectory 'D:\Rotator\new' -WindowStyle Hidden `
  -RedirectStandardOutput 'D:\Rotator\new\rotator.log' -RedirectStandardError 'D:\Rotator\new\rotator.err.log'
```

Watch it with `Get-Content D:\Rotator\new\rotator.log -Wait`. This is a console-host issue, not a rotator bug.

## 6. Misc

- Node 26 prints `DEP0190` (child_process `shell: true` with args) when `prune-opencode.mjs` or `run-loop.mjs` shells out on Windows. It is a warning on stderr only; calls work. `shell: process.platform === 'win32'` is kept as spec'd because `opencode` is a `.cmd` shim on Windows.
- `.gitignore` covers `keys.json`, `accounts.json`, `keys.incoming.txt`, `keys.rejected.txt`, `proxies.txt`, `run.log`, `STATE.md`, `*.tmp`, `*.bak-*`. `rotator.err.log` is not covered (not in spec); it is not created by normal runs.
