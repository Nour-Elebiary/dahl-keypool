# dahl-keypool — project documentation

Local-only toolkit that sits in front of `https://inference.dahl.global` (Dahl). It pools Dahl API keys, exposes **one** OpenAI-compatible endpoint at `http://127.0.0.1:8787/v1`, rotates keys **only** when Dahl rejects one with `402`/`401`, waits out `429 model_concurrency` on the same key/model, keeps exactly one dummy `dahl` credential in opencode, and can drive `opencode` through a task list unattended.

The original build spec is `dahl-keypool-BUILD.md`; implementation decisions, deviations and test logs are in `NOTES.md`. This file is the single overview of how everything fits together and how to run it.

---

## 1. Architecture

```
                         keys.incoming.txt
                    (one key per line, optional TAB label)
                                │  fs.watchFile every 2 s
                                ▼
 opencode ──► 127.0.0.1:8787/v1  ──►  rotator.mjs  ──► https://inference.dahl.global/v1
 (all providers)              │        │  picks a live key from keys.json
                              │        │  rotates on 402 / 401 only
                              │        │  sleeps 45–90 s and retries on 429 model_concurrency
                              │        ▼
                              │     keys.json  ◄── retired keys marked "dead" + reason
                              │        │
                              │        ├── balance poll  GET /tokens/current
                              │        ├── heartbeat every 36 h idle  POST /v1/chat/completions (GLM Flash)
                              │        └── after rotation: prune-opencode.mjs (keeps 1 dahl cred)
                              ▼
                        run-loop.mjs ──► opencode run -m dahl/zai-org/GLM-5.3-Flash …
                               │          tasks.md  →  STATE.md / run.log
                               └─► mint.mjs (legacy: browser-required now, see §7)
```

- Everything is Node 20+ ESM, no npm dependencies (optional `undici` for `mint.mjs` proxies).
- State lives in flat JSON / text files next to the scripts. Nothing leaves the machine except requests to `inference.dahl.global`.

---

## 2. Files in `D:\Rotator\new`

| File | Role |
|---|---|
| `rotator.mjs` | The HTTP server on `127.0.0.1:8787`: `/status`, `/ingest`, `/prune`, `/v1/models`, `/v1/chat/completions`, `/v1/responses`. Owns key selection, rotation, retry, balance polling, heartbeat. |
| `prune-opencode.mjs` | Deletes every opencode `dahl` credential except one (or writes only one dummy `dahl` entry into `auth.json`). Never touches other providers. `--dry` previews. |
| `run-loop.mjs` | Drives `opencode run` through `tasks.md` unattended: first task in full, later ones with `--continue`; crash retry ×3; quota wait/retry up to `--max-waits`; appends to `run.log` and `STATE.md`. |
| `mint.mjs` | Legacy account minter. **No longer usable** — Dahl now requires browser signup (`403 browser_required`). Kept as reference. |
| `opencode.json` | Project-local opencode config: only the `dahl` provider, pointing at the rotator. |
| `keys.json` | Pool state (array of key records). Runtime state, gitignored. |
| `accounts.json` | Minted account fingerprints (legacy `mint.mjs`). Gitignored. |
| `keys.incoming.txt` | Drop-box for pasted keys. The rotator claims (empties) it every 2 s. Gitignored. |
| `keys.rejected.txt` | Append log of rejected keys: `timestamp<TAB>reason<TAB>line`. |
| `proxies.txt` | Optional proxies for legacy `mint.mjs` (one per line, `#` comments). |
| `tasks.md` | Task list consumed by `run-loop.mjs` (one task per line; `#` lines ignored). **Currently still the spec's example tasks — replace with real ones before running the loop.** |
| `STATE.md` | Result of the run loop: `- [x] <task>` done, `- [ ] <task>` blocked. |
| `run.log` | `run-loop.mjs` log (created on first run). |
| `rotator.log` / `rotator.err.log` | Rotator output when started detached (§5). |
| `NOTES.md` | Decisions, spec deviations, verification results. |
| `dahl-keypool-BUILD.md` | The original build specification (not edited). |
| `README.md`, `.gitignore` | Short readme; ignores `keys.json`, `accounts.json`, inbox/rejected, `proxies.txt`, `run.log`, `STATE.md`, `*.tmp`, `*.bak-*`. |
| `verify.mjs`, `prune-opencode.mjs.spec` | Leftovers from the implementation session (spec-diff helper and a copy of the spec `prune-opencode.mjs`). Unused; safe to delete. |

---

## 3. `rotator.mjs` in detail

Constants (env overrides):

| Env var | Default | Meaning |
|---|---|---|
| `ROTATOR_PORT` | `8787` | Listen port (binds `127.0.0.1` only). |
| `ROTATOR_LOW_TOKENS` | `100000` | Keys below this are used last and retired on balance poll. |
| `ROTATOR_HEARTBEAT_H` | `36` | Idle hours before a key gets a heartbeat request. |
| `DAHL_MODEL` | `zai-org/GLM-5.3-Flash` | Model used for heartbeats and legacy mint verify. |
| `ROTATOR_CAPACITY_RETRIES` | `8` | Max `429 model_concurrency` retries before handing the 429 to the client. |
| `OPENCODE_PRUNE` | on (`0` disables) | Whether to call `pruneOpencode()` at boot and after each rotation. |

### Key selection (`active()`)
1. First `live` key with `tokens > ROTATOR_LOW_TOKENS`.
2. Otherwise first `live` key with `tokens > 0`.
3. Otherwise `null`.

### Ingest (`keys.incoming.txt`)
- Watched with `fs.watchFile` every 2 s; also triggered at boot and from the click-path `POST /ingest`.
- Lines: `key` or `key<TAB>label` (also splits on `,`, `|`, `;`). `#` comments and blanks ignored.
- Line must match `/^dahl_[A-Za-z0-9_-]{8,}$/`; otherwise `rejected: malformed key`.
- Duplicate of an existing pool key → `duplicate`.
- Balance check: `GET https://inference.dahl.global/tokens/current` with `Authorization: Bearer <key>`. Non-2xx → `balance check <status>`. Zero tokens → `key holds 0 tokens — allocate first`. Transport error → `transport: <msg>`.
- Accepted keys are appended to `keys.json` as `{ key, keyId: null, username, tokens, status: "live", addedAt, lastUsed: 0, lastCheck }`.
- Inbox is emptied before the async work so lines are claimed exactly once (an in-flight guard `ingesting` prevents overlap).
- Tokens read from `tokens`, `available_tokens`, or `balance` — real Dahl returns `{"available_tokens": 100000000}`.

### Rotation rules (complete list)
- **`402`** from upstream: retire that key (`not enough for request` if body matches `/needs at least/i`, else `exhausted`), retry with the next active key. Same request body.
- **`401`** from upstream: retire the key (`unauthorized`), retry with the next active key.
- **`429`** whose body matches `/model_concurrency|concurren|wait for the paid/i`: increment capacity counter, log `429 capacity — sleeping Ns (n/8), same key, same model`, sleep a random 45–90 s, and continue with the **same key and same model** (the loop re-reads `active()`, which returns the same key since nothing was retired). At the cap, the upstream 429 is returned to the client unchanged.
- Any other status (400, 404, 5xx…): returned to the client verbatim (status + body). The key is **not** retired.
- Transport error / timeout: log and retry after 1.5–5 s.
- No live key: tries `ingest()`, sleeps 2 s, retries; after a few attempts returns `503` JSON `{"error":{"message":"no live keys — drop some into keys.incoming.txt","type":"rotator"}}`.
- Max attempts per request: 40.
- **The request body is forwarded verbatim** — the rotator never rewrites `model` and has no model fallback.

### Success path
- `touch()` updates `lastUsed`.
- Response status and `Content-Type` are passed through, plus `X-Rotator-Key: <pool index>` and `Cache-Control: no-cache`.
- Body is streamed (`Readable.fromWeb(up.body).pipe(res)`), so SSE (`stream: true`) works pipe-for-pipe.
- A background `pollBalance()` calls `GET /tokens/current`; updates `tokens` and `lastCheck`; if `tokens < ROTATOR_LOW_TOKENS` retires the key (`balance <n>`).

### Retire + prune
- `retire(index, why)` sets `status: "dead"`, `retiredAt`, `retiredWhy`; keeps the record in `keys.json`.
- Logs `key <i> retired (<why>) — <n> live left`.
- Schedules `pruneOpencode()` 1.5 s later when `OPENCODE_PRUNE !== '0'`.

### Heartbeat
- Hourly timer scans live keys; any key with `lastUsed` older than 36 h (or never used) gets a minimal `POST /v1/chat/completions` with `DAHL_MODEL` (`max_tokens: 8`), then `lastUsed` is refreshed. Keeps free-tier grants active.

### Endpoints
| Method & path | Behaviour |
|---|---|
| `GET /status` | `{ active: <index|null>, live: <n>, keys: [{ i, user, status, tokens }] }` |
| `POST /ingest` | Trigger inbox ingest; returns `{"ok":true}`. |
| `POST /prune` | Trigger `pruneOpencode()`; returns `{"ok":true}`. |
| `GET /v1/models` (or any path ending `/models`) | Proxies `GET <BASE>/v1/models` verbatim. |
| `POST /v1/chat/completions`, `POST /v1/responses` | Main inference proxy (path passed through). |
| anything else | `404 {"error":"not found"}`. |

---

## 4. `prune-opencode.mjs`

Goal: keep exactly one `dahl` credential in opencode; never touch other providers.

- Path A (`auth.json` exists at `opencode debug paths data` / `~/.local/share/opencode`): reads `auth.json`, keeps the `dahl` entry (or last `dahl*` key), drops the rest, writes `{"type":"api","key":"dahl-rotator"}` for the kept key, backs up the file (`auth.json.bak-<ts>`), mode `0600`.
- Path B (opencode 2.x — credentials live in a DB, no `auth.json`): runs `opencode auth list --format json`, collects `connections[].id` where `type === "credential"` under a provider matching `/^dahl/i`. Fewer than 2 ids → silent no-op (exit 0). Otherwise keeps the last id, runs `opencode auth logout dahl <id>` for the others and `opencode auth switch dahl <keepId>` (falls back to single-arg form). Falls back to the old `auth list` table regex if JSON parsing fails.
- CLI: `node prune-opencode.mjs [--dry]`.
- Installed opencode here is **v2.6.1**; the spec's table regex no longer matched its output, hence the JSON-shape adaptation (recorded in `NOTES.md` §2).
- Current machine: 1 dahl credential (`Dahl 21`) → no-op.

---

## 5. Running it

### Start the rotator (detached — recommended)
Running it attached in a PowerShell console can freeze it: if text gets selected in the window (QuickEdit), `console.log` blocks and stalls Node's event loop, so `/status` times out while the process still lives. Detach it with output to a file:

```powershell
Start-Process node -ArgumentList 'rotator.mjs' -WorkingDirectory 'D:\Rotator\new' -WindowStyle Hidden `
  -RedirectStandardOutput 'D:\Rotator\new\rotator.log' -RedirectStandardError 'D:\Rotator\new\rotator.err.log'
```

Check:
```powershell
Get-Content D:\Rotator\new\rotator.log -Tail 20
(Invoke-WebRequest http://127.0.0.1:8787/status -UseBasicParsing).Content
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*rotator.mjs*' } | Select-Object ProcessId, CreationDate
```

Stop: `Stop-Process -Id <pid> -Force` (or `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*rotator.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`).

The Node 26 `DEP0190` warning in `rotator.err.log`/console is harmless (it comes from `child_process` with `shell: true` calling the `opencode.cmd` shim).

### Add keys (the supported way — browser-created keys)
1. Open `https://inference.dahl.global/account` in a browser, sign in / create an account, make sure tokens are allocated to the API key (the account page shows the key and its allocation).
2. Paste it into the inbox:
```powershell
cd D:\Rotator\new
"dahl_your_key_here`tacct-01" | Add-Content keys.incoming.txt
Start-Sleep 4
(Invoke-WebRequest http://127.0.0.1:8787/status -UseBasicParsing).Content
```
Expect `"live": 1` and the token balance in `/status`. If not, look at `rotator.log` and the tail of `keys.rejected.txt`.

### Verify by hand
```powershell
$k = (Get-Content D:\Rotator\new\keys.json -Raw | ConvertFrom-Json)[0].key
curl.exe -sS -H "Authorization: Bearer $k" https://inference.dahl.global/tokens/current
curl.exe -sS -i -X POST http://127.0.0.1:8787/v1/chat/completions -H "Content-Type: application/json" `
  --data '{\"model\":\"zai-org/GLM-5.3-Flash\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply with exactly: dahl-ok\"}],\"max_tokens\":32}'
```

### opencode
- User config: `%USERPROFILE%\.config\opencode\opencode.json`. All 15 providers and all their models are intact; **only the `dahl` block was configured** for the rotator:
```json
"dahl": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Dahl",
  "options": { "baseURL": "http://127.0.0.1:8787/v1", "apiKey": "dahl-rotator" },
  "models": {
    "zai-org/GLM-5.3-Flash": { "name": "GLM 5.3 Flash" }
  }
}
```
  Earlier backups in that folder: `opencode.json.bak-keypool-*`, `opencode.json.bak-models-*`, `opencode.json.bak-glm-only-*`.
- Project copy `D:\Rotator\new\opencode.json` has only the `dahl` provider with the same single model.
- `opencode models` lists exactly one dahl model: `dahl/zai-org/GLM-5.3-Flash`.
- Run: `opencode run -m dahl/zai-org/GLM-5.3-Flash "…"`.
- Because `dahl` only offers `zai-org/GLM-5.3-Flash`, any dahl request from opencode is GLM, and the rotator forwards the model untouched across key rotations and capacity retries — no model fallback anywhere. Other providers are selected explicitly by their own `provider/model` ids and never pass through the rotator.

### Unattended loop (`run-loop.mjs`)
Replace the example lines in `tasks.md` with real tasks, then:
```powershell
cd D:\Rotator\new
node run-loop.mjs --dir . --model "dahl/zai-org/GLM-5.3-Flash"
```
Flags: `--dir` (default `.`), `--model` (default `dahl/zai-org/GLM-5.3-Flash`), `--tries` (3), `--max-waits` (6), `--quota-wait-min` (30).
Behaviour:
- Task 1 is sent as `opencode run -m <model> <task>`. Every later invocation (success, retry, quota resume) is `opencode run -m <model> --continue` — the task text is never re-sent.
- Exit 0 → `OK`, appends `- [x] <task>` to `STATE.md`.
- Non-zero whose output matches `/429|model_concurrency|wait for the paid|rate.?limit|quota|too many requests|overloaded|capacity/i` → quota stop: waits `--quota-wait-min` minutes, retries `--continue`; after more than `--max-waits` → `quota cap … — BLOCKED`, appends `- [ ] <task>`, moves to next task.
- Other non-zero → retried after 30 s up to `--tries`; then `failed 3x — BLOCKED`, `- [ ] <task>`, next task.
- Logs to console and `run.log`; `queue drained` at the end.

### Legacy `mint.mjs` (non-functional against current Dahl)
It creates an account per key, allocates 100M tokens, verifies with `zai-org/GLM-5.3-Flash`, revokes extra keys, stores the fingerprint in `accounts.json` and key in `keys.json`. Flags/env: `--count <n>`, `DAHL_TARGET` (20), `DAHL_AMOUNT` (100 000 000), `DAHL_GAP_MIN`/`DAHL_GAP_MAX` (6–18 s), `DAHL_MODEL`, optional `proxies.txt` with `undici`. **Dahl now rejects API signup with `403 {"code":"browser_required","message":"Sign up at https://inference.dahl.global/account in a browser."}`**, so it only loops on `blocked (403) — cooling down`. Use the browser + paste flow instead.

---

## 6. Live state (as of 2026-12-18 01:54 +02:00)

- Rotator running detached, PID **14376** (PID changes if restarted), log `D:\Rotator\new\rotator.log`.
- Pool: 1 live key, label `acct-01` (key `dahl_Jtgia…WJsYE`; full value in `keys.json`), **100 000 000** available tokens at ingest, spent down to ~99 999 220 after tests. `active: 0`, `live: 1`.
- The earlier pasted key `dahl_GSfKx…` is invalid (upstream `401 invalid_api_key`); two attempts are recorded in `keys.rejected.txt`.
- opencode keeps a single dahl credential (`Dahl 21`), untouched by the rotator because no rotation has happened yet.
- No `run.log`/`STATE.md` content yet — the unattended loop has not been started.

---

## 7. Dahl live behaviour discovered during verification

- **Token balance shape**: `GET /tokens/current` → `200 {"available_tokens":100000000}` (the rotator reads `tokens ?? available_tokens ?? balance`).
- **Model catalogue** (`GET /v1/models`): `MiniMaxAI/MiniMax-M2.7`, `deepseek-ai/DeepSeek-V4-Flash-0731`, `zai-org/GLM-5.3-Flash`.
  - The spec's `zai-org/GLM-5.3` **no longer exists** — chat returns `404 {"code":"model_not_found"}`. Configs and `run-loop.mjs` default were corrected to `zai-org/GLM-5.3-Flash`.
  - The project is intentionally limited to GLM: the `dahl` provider exposes only `zai-org/GLM-5.3-Flash`. Other providers in opencode keep all their own models.
- **Capacity limiting**: free-tier keys often get `429 {"error":{"code":"model_concurrency","message":"This model is at concurrency capacity. Paid accounts are admitted first. Top up at https://inference.dahl.global/account — $0.02 per 1M tokens (in + out + cached) on any model. Retry after Retry-After, or switch model. …","type":"rate_limit_error"}}` with `Retry-After: 10`. The rotator handles it as designed: same key, same model, 45–90 s sleep, up to 8 retries, then the 429 is handed back (opencode itself also retries). Occasional upstream `502`s were also passed through and retried by opencode.
- **Signup**: `POST /v1/auth/signup` → `403 browser_required`; accounts/keys must be created in a browser.
- **Verified end-to-end live**: ingest → `/status` (`live: 1`), non-stream chat `200` (`X-Rotator-Key: 0`), SSE streaming `200 text/event-stream` ending `data: [DONE]`, `/v1/models` passthrough, and `opencode run -m dahl/MiniMaxAI/MiniMax-M2.7 "Reply with exactly: dahl-ok"` → `dahl-ok`, exit 0 (run under the then-available model before the list was cut to GLM; GLM requests hit the 429-capacity path and were retried by the rotator).
- Rotator logic (402 → retire + next key; 401 → retire; 429 same key/model; other statuses verbatim; balance-poll retire below `ROTATOR_LOW_TOKENS`) was separately tested 19/19 against a local stand-in upstream; see `NOTES.md` §3.

---

## 8. Optional: hard-lock the rotator to GLM

Config-wise the dahl provider already exposes only GLM. To also make the rotator itself refuse any non-GLM model, insert in `inference()` right after `const stream = !!body.stream;` (line 137 of `rotator.mjs`):

```js
const model = typeof body.model === 'string' ? body.model : '';
if (!/^zai-org\/GLM-/.test(model)) {
  return fail(res, 400, `dahl rotator allows only GLM models (got "${model}")`);
}
```

Then restart the rotator (§5) so the change loads. Requests for MiniMax/DeepSeek would get an immediate `400` instead of reaching Dahl; GLM requests, 402/401 rotation and 429 retries are unchanged.

---

## 9. Spec deviations / differences from `dahl-keypool-BUILD.md`

| Area | Spec | Actual |
|---|---|---|
| User opencode config | write the §8 file | merged only the `dahl` block into the existing 15-provider config (backed up first). |
| `pruneViaCli()` | table regex on `opencode auth list` | adapted to `auth list --format json` + `auth logout dahl <id>` / `auth switch dahl <id>` for opencode 2.6.1; table fallback kept. |
| `dahl` models in opencode config | `zai-org/GLM-5.3`, `zai-org/GLM-5.3-Flash` | only `zai-org/GLM-5.3-Flash` (the other model is no longer offered). |
| `run-loop.mjs` default model | `dahl/zai-org/GLM-5.3` | `dahl/zai-org/GLM-5.3-Flash`. |
| `mint.mjs` | mints accounts via API | cannot — Dahl requires browser signup now; kept unmodified. |
| `rotator.mjs` | — | unchanged (all behaviour above is the spec code). |
| `.gitignore` | — | does not list `rotator.err.log`; add if you start using git. |

All remaining code is byte-identical to the spec (verified by `verify.mjs` before the live-config edits).

---

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `/status` hangs but process is alive | Windows console QuickEdit froze Node's stdout. Start detached (§5) and use `rotator.log`. |
| `live: 0` after pasting a key | Check `keys.rejected.txt` tail: `balance check 401` = invalid/revoked/miscopied key; `key holds 0 tokens — allocate first`; `duplicate`; `malformed key`. Test directly: `curl.exe -sS -H "Authorization: Bearer <key>" https://inference.dahl.global/tokens/current`. |
| Requests come back `429 model_concurrency` after long waits | GLM-5.3-Flash capacity is contended for free-tier keys; the rotator retries 8× then hands the 429 to opencode, which retries too. Nothing is broken; paid accounts are admitted first. |
| `404 model_not_found` for `zai-org/GLM-5.3` | That model was removed by Dahl; always use `zai-org/GLM-5.3-Flash`. |
| `opencode` shows several `dahl` accounts | `node prune-opencode.mjs --dry`, then `node prune-opencode.mjs` (keeps one, logs out/slices the rest, never touches other providers). |
| `run-loop` marks tasks `- [ ] BLOCKED` | Check `run.log`: `failed 3x` = opencode crashed 3×; `quota cap` = quota/429 persisted beyond `--max-waits`. |
| `DEP0190 DeprecationWarning` | Harmless Node 26 warning from `child_process` with `shell: true` invoking the `opencode.cmd` shim. |

---

## 11. Quick command reference

```powershell
cd D:\Rotator\new

# start rotator detached
Start-Process node -ArgumentList 'rotator.mjs' -WorkingDirectory 'D:\Rotator\new' -WindowStyle Hidden `
  -RedirectStandardOutput 'D:\Rotator\new\rotator.log' -RedirectStandardError 'D:\Rotator\new\rotator.err.log'

# live status
(Invoke-WebRequest http://127.0.0.1:8787/status -UseBasicParsing).Content

# paste a key
"dahl_your_key`tacct-02" | Add-Content keys.incoming.txt

# watch log
Get-Content rotator.log -Tail 20 -Wait

# prune opencode dahl creds
node prune-opencode.mjs --dry
node prune-opencode.mjs

# unattended tasks with GLM
node run-loop.mjs --dir . --model "dahl/zai-org/GLM-5.3-Flash"

# syntax check all
Get-ChildItem *.mjs | ForEach-Object { node --check $_.Name; "$($_.Name) -> $LASTEXITCODE" }
```
