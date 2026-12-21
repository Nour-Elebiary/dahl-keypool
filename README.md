# dahl-keypool: local Dahl rotator + optional harvester

A local-only kit that puts one OpenAI-compatible endpoint in front of a pool of
free Dahl keys, so **any** coding agent or OpenAI-compatible client can use it
without knowing the pool exists. It has two independent parts in this one repo:

- **Rotator** (`rotator.mjs` + `run-rotator.ps1`): the server on
  `http://127.0.0.1:8787/v1`. Reads the pooled keys from `keys.json`, rotates
  only on `402`/`401`, waits out `429` capacity and escrow errors on the same
  key and model, and never retires a key for a capacity/escrow error.
- **Harvester** (`harvest/`): optional key supply that tops the pool back up
  through the Dahl browser signup. Nothing else depends on it; run it only if
  you want more keys (`harvest/README.md`).

## Layout

```
rotator.mjs            the server (OpenAI-compatible /v1 on 127.0.0.1:8787)
run-rotator.ps1        start / restart / stop the rotator detached, waits for /status
mint.mjs, verify.mjs   build-time helpers (key minting, endpoint checks)
prune-opencode.mjs     keeps exactly one dummy `dahl` credential in opencode auth
run-loop.mjs, tasks.md original unattended task loop (still usable)
opencode.json          ready-to-copy OpenCode provider snippet for any project
harvest/               optional key supply: harvest.mjs, signup.mjs,
                       run-harvest.ps1, selectors.json, README.md
keys.json              live pool (secret, gitignored)
accounts.json          browser-signup accounts (secret, gitignored)
keys.incoming.txt      ingest queue (secret, gitignored)
```

## Quick start

```powershell
# 1. start (or restart) the rotator; waits until /status answers
powershell -ExecutionPolicy Bypass -File D:\Rotator\new\run-rotator.ps1 -Restart

# 2. check the pool
(Invoke-WebRequest http://127.0.0.1:8787/status -UseBasicParsing).Content

# 3. optional: top up the pool (browser signup, visible Chromium window)
powershell -ExecutionPolicy Bypass -File D:\Rotator\new\harvest\run-harvest.ps1 -Accounts
```

`run-rotator.ps1` passes `ROTATOR_CAPACITY_RETRIES=14` (override with
`-CapacityRetries N`) and `ROTATOR_PORT=8787` (override with `-Port`). To run it
in the foreground instead: `node rotator.mjs` in this folder.

## Use it from any coding agent

The endpoint is plain OpenAI-compatible:

| Setting | Value |
|---|---|
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | `dahl-rotator` (literal dummy; the rotator injects the real key) |
| Models | `zai-org/GLM-5.3-Flash`, `deepseek-ai/DeepSeek-V4-Flash-0731`, `MiniMaxAI/MiniMax-M2.7` |

For OpenCode, copy `opencode.json` from this folder into the project root (or
merge its `provider.dahl` block into an existing config). It registers only the
provider and its models; it sets **no** default agent, default model, or
permission overrides, so the project keeps its normal `build`/`plan` agents.
Then pick the model normally (`/models`, `-m dahl/zai-org/GLM-5.3-Flash`, or
`"model": "dahl/..."` in your own config) and pass `--agent build` if you want
to be explicit in scripts.

The same base URL + key + model id works with any other OpenAI-compatible CLI
or SDK; the agent never sees `keys.json`.

## Behaviour you should know

- `429 capacity` / `model_concurrency`: free accounts queue behind paid ones.
  The rotator sleeps 45-90 s, retries the same key and model, up to
  `ROTATOR_CAPACITY_RETRIES` times. Read it as "wait", not "failed".
- `no escrow capacity: insufficient escrow balance`: upstream settlement is dry
  for a request that is too large (prompt + max output). Treated like capacity:
  retried, never retires the key. If it surfaces to the client, retry in a
  smaller/fresh session.
- `402`: the key is actually exhausted -> retire it and replay on the next live
  key. `503 no live keys` means the pool is empty: add keys via
  `keys.incoming.txt` + `POST /ingest`, or run the harvester.
- Heartbeat every 36 h keeps idle keys from burning their 7-day free grant.

Older design notes live in `PROJECT.md`, `NOTES.md`, and `dahl-keypool-BUILD.md`.
