# samvada-app

Desktop app for macOS, Windows and Linux for [samvada](https://github.com/ffuhrnew/samvada), a Reticulum / LXMF
client core with plugins.

The app connects to a samvada core, either one that is already running (on this computer or anywhere on the
network) or one the app starts itself as a child process (the *sidecar*, see below). It talks to the core only
through its API v1 (HTTP `/api/v1` + WebSocket `/ws`) and contains no core code. The interface is [samvada-web](https://github.com/ffuhrnew/samvada-web), bundled
into the app; [samvada-tui](https://github.com/ffuhrnew/samvada-tui) is the terminal sister.

**Status:** connect window, the full samvada-web UI, optional own core (sidecar, needs the samvada core installed),
installers built by CI. No app icon yet. The core is a separate install, it is not bundled into the app.

## Install: core first, then (optionally) the service, then the app

The app is only a client. The core (the program `samvada`) is installed separately, like a server:

1. **Install the core.** Download the package for your system from the
   [core's latest release](https://github.com/ffuhrnew/samvada/releases/latest) and install it:
   `.deb` (`sudo apt install ./samvada_<version>_<arch>.deb`), setup `.exe` (Windows), `.dmg` with a `.pkg` (macOS).
   It brings its own Python. Details: the core's `docs/install.md`.
2. **Optional: run the core as a service** (a core that is always on, port 8000). Linux:
   `sudo /usr/share/samvada/install-service.sh`; macOS: `/usr/local/share/samvada/install-service.sh`.
   The token is in the service's `samvada.env` (Linux: `/opt/samvada/samvada.env`). Skip this step if you only want the
   app's own core.
3. **Install this app** and start it. Then either enter the address of a running core (the service:
   `http://127.0.0.1:8000` + its token), or click *Start a local core on this computer*, which needs step 1 but not step 2.

Without step 1 the button for the local core explains what is missing.

## Use

Download the installer for your system from the [latest release](https://github.com/ffuhrnew/samvada-app/releases/latest):
`.dmg` (macOS, Apple silicon `arm64` or Intel `x64`), `.exe` (Windows), `.AppImage` or `.deb` (Linux, x64 or arm64).
The builds are not signed yet: on macOS open the app the first time with right click → *Open*
(or `xattr -dr com.apple.quarantine /Applications/samvada.app`); on Windows choose *More info → Run anyway*.

On start the app asks for the core's address and, if the core was started with `--token`, the token.
A core on the same computer needs no token. Change the core later with *File → Connection…* (Ctrl/Cmd+K).
The address is saved; the token only if you tick *Remember token* and the system offers encryption
(macOS Keychain, Windows DPAPI, a Linux keyring). Without a keyring the token is asked again on every start.

Start options (they win over the saved connection, and are not saved):

    samvada --url http://10.10.10.156:8000 --token-file ~/.samvada-token
    samvada --url http://10.10.10.156:8000 --token <token>     # visible in the process list, prefer --token-file
    SAMVADA_URL=http://10.10.10.156:8000 SAMVADA_TOKEN=<token> samvada

### Own core on this computer (sidecar)

If you have no core running, click *Start a local core on this computer* in the connect window (or start the app
with `--local-core`). The app then runs `samvada --port 0 --ready-line --exit-on-stdin-eof` for you, on loopback,
with a random token, and keeps its identity and data in the app's data folder (`<userData>/core`). When the app quits,
the core stops with it. Your address in the network is that core's identity, so keep that folder.

The app finds the core like this: `SAMVADA_CORE` (a full command), else `samvada` on the PATH, else the places where the
core's packages install it (`/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`; on Windows
`%LOCALAPPDATA%\Programs\samvada-core` and `%ProgramFiles%\samvada-core`; an app started from the Dock or Start menu has no
shell PATH, hence these), else a Python that can `import samvada` (`SAMVADA_PYTHON`, `python3`, `python`, `py -3`).
A core that does not offer `--ready-line` (too old) counts as not found. The core is a separate install, see above.

## How it works

The core refuses requests whose `Origin` differs from its host, so a page loaded from disk could not use a remote
core. The app therefore runs a tiny server on `127.0.0.1` (random port) that serves samvada-web and forwards `/api`
and `/ws` to the chosen core, adding the token. Only the app's own window can use it: the server checks the Host and
Origin headers and needs a random per-start secret, held in an httpOnly cookie that page scripts cannot read.
Nothing changes in the core or in samvada-web.

## Develop

    npm install
    npm run fetch-ui        # samvada-web into ui/ (latest release; or SAMVADA_WEB_DIST=../samvada-web/dist)
    npm start -- --url http://127.0.0.1:8000
    npm run typecheck       # JSDoc types checked by TypeScript
    npm test                # unit tests; plus an integration test against a real core if `samvada` is importable
                            # (pip install git+https://github.com/ffuhrnew/samvada, or SAMVADA_PYTHON=<venv python>)
    npm run dist            # installer for this system into dist/

Release: start the `build` workflow by hand (`gh workflow run build.yml -R ffuhrnew/samvada-app --ref main`) or push
a tag `vX.Y.Z`; the installers are attached to the release.

## Layout

| Path | What |
|---|---|
| `src/main.js` | Electron main process: connection, windows, menu |
| `src/proxy.js` | local same-origin server: samvada-web files + forwarding to the core |
| `src/core.js` | starts and stops the sidecar core (command discovery, ready line) |
| `src/config.js` | address/token from command line, environment or saved file |
| `src/connect.*` | connect window |
| `scripts/fetch-ui.mjs` | puts samvada-web's build into `ui/` |
| `tests/` | unit tests, integration test with `samvada.testing` |

## Contract

The API is defined by the core repo: `docs/api-v1.md`, `docs/openapi.json`. This app only uses what the API offers;
missing features are requested in the core, not worked around here.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE) (with a note on Reticulum by Mark Qvist).
