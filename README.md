# samvada-app

Desktop app for macOS, Windows and Linux for [samvada](https://github.com/ffuhrnew/samvada), a Reticulum / LXMF
client core with plugins.

The app is a **thin client**: it connects to a samvada core that is already running (on this computer or anywhere
on the network) and talks to it only through the core's API v1 (HTTP `/api/v1` + WebSocket `/ws`). It contains no
core code and starts no core. The interface is [samvada-web](https://github.com/ffuhrnew/samvada-web), bundled
into the app; [samvada-tui](https://github.com/ffuhrnew/samvada-tui) is the terminal sister.

**Status:** first version – connect window, the full samvada-web UI, installers built by CI. No app icon yet.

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
| `src/config.js` | address/token from command line, environment or saved file |
| `src/connect.*` | connect window |
| `scripts/fetch-ui.mjs` | puts samvada-web's build into `ui/` |
| `tests/` | unit tests, integration test with `samvada.testing` |

## Contract

The API is defined by the core repo: `docs/api-v1.md`, `docs/openapi.json`. This app only uses what the API offers;
missing features are requested in the core, not worked around here.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE) (with a note on Reticulum by Mark Qvist).
