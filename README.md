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
ensure-deps.ps1        first-layer dependency bootstrap shared by both launchers
ensure-deps.mjs        Node-side dependency checks/installs (npm packages, browser)
mint.mjs, verify.mjs   build-time helpers (key minting, endpoint checks)
prune-opencode.mjs     keeps exactly one dummy `dahl` credential in opencode auth
run-loop.mjs, tasks.md original unattended task loop (still usable)
opencode.json          ready-to-copy OpenCode provider snippet for any project
harvest/               optional key supply: harvest.mjs, signup.mjs,
                       run-harvest.ps1, selectors.json, README.md
installer/             Windows installer source + build-installer.ps1
dist/                  built installer (DahlRotator-Setup.exe)
assets/                app icon (.ico + .png)
keys.json              live pool (secret, gitignored)
accounts.json          browser-signup accounts (secret, gitignored)
keys.incoming.txt      ingest queue (secret, gitignored)
```

## Install on Windows

Run **`dist\DahlRotator-Setup.exe`** and follow the wizard. It is a normal
per-user Windows installer (no administrator rights required by default):

- installs into `%LOCALAPPDATA%\Programs\Dahl Rotator` (folder is selectable)
- creates a **Start Menu > Dahl Rotator** folder with Rotator, Harvester and
  Uninstall shortcuts, plus optional Desktop shortcuts (both on by default)
- registers **Settings > Apps > Installed apps > Dahl Rotator** with the app
  icon and an uninstaller
- copies keys/accounts already present in the destination folder untouched;
  no keys or account data are bundled with the installer

The installed launchers still run the first-layer dependency check, so missing
Node.js >= 20, npm, patchright or Chromium are installed automatically on first
launch. Uninstall from Settings, the Start Menu folder, or
`uninstall.exe --silent` in the install folder.

Build the installer again after changing kit files:

```powershell
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

Silent install / uninstall (for scripting or tests):

```powershell
.\dist\DahlRotator-Setup.exe --silent --dir "$env:LOCALAPPDATA\Programs\Dahl Rotator"
& "$env:LOCALAPPDATA\Programs\Dahl Rotator\uninstall.exe" --silent
```

## Quick start (portable kit)

Run these from the kit folder (or prefix the script path with its full path).
All paths are relative to where the kit lives, so the folder can be copied or
cloned anywhere.

```powershell
# 1. start (or restart) the rotator; waits until /status answers
powershell -ExecutionPolicy Bypass -File .\run-rotator.ps1 -Restart

# 2. check the pool
(Invoke-WebRequest http://127.0.0.1:8787/status -UseBasicParsing).Content

# 3. optional: top up the pool (browser signup, visible Chromium window)
powershell -ExecutionPolicy Bypass -File .\harvest\run-harvest.ps1 -Accounts
```

`run-rotator.ps1` passes `ROTATOR_CAPACITY_RETRIES=14` (override with
`-CapacityRetries N`) and `ROTATOR_PORT=8787` (override with `-Port`). To run it
in the foreground instead: `node rotator.mjs` in this folder.

## Dependencies (auto-installed)

Both launchers run a first-layer dependency check (`ensure-deps.ps1`) before
starting anything and install whatever is missing:

- **Rotator**: PowerShell 5.1+ tooling, Node.js >= 20, npm.
- **Harvester**: the above plus the `patchright` npm package and, with
  `-Accounts`, the patchright Chromium browser. `undici` is installed on
  demand if `proxies.txt` has entries.

Missing Node.js is downloaded as a portable LTS build into `.tools/` (or via
`winget` if the download fails) and prepended to the launcher's PATH, so no
system-wide install is required. Missing npm packages and the browser are
installed automatically with `npm ci`/`npm install` and
`patchright install chromium`. Checks are idempotent and need internet only
when something is actually missing. Direct `node` entrypoints (`rotator.mjs`,
`harvest/harvest.mjs`, `harvest/signup.mjs`) also check the Node version and
auto-install their package/browser dependencies.

Run the check manually without starting anything (`-CheckOnly` never
installs; drop it to install missing pieces):

```powershell
powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role rotator
powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role harvest -Browser
powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role all -CheckOnly
```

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
