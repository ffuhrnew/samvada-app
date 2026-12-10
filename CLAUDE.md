# samvada-app – notes for Claude

- Answer the user in German; code, comments, commits in English (comments explain what / why / how). Type hints, tests.
- This repo is ONLY the desktop app (macOS, Windows, Linux). It talks to a samvada core through the HTTP/WebSocket API
  and nothing else. Never add core code here; never read core internals to work around the API.
- Contract (repo ffuhrnew/samvada, read these, not the source): docs/api-v1.md, docs/openapi.json (API v1.0.0, frozen,
  only additive changes; ignore unknown fields/events), docs/plugin-api-v1.md (plugin pages arrive as UI nodes:
  Heading, Text, Micron, Table, KeyValue, Bullets, Progress, Divider, Button, Field, Form; Page.refresh_seconds),
  examples/minimal_client.py. Test helpers: `samvada.testing` (FakeEngine, build_app, ping plugin).
- Reference front ends with the same job: ffuhrnew/samvada-tui, ffuhrnew/samvada-web. Reuse their approach, do not reinvent.
- Auth: `Authorization: Bearer <token>` (WebSocket/links: `?token=`). Keep the auth method replaceable: RNS-identity
  login will come later as a core plugin.
- License Apache-2.0, with a respectful reference to Mark Qvist / Reticulum (see NOTICE of the core).
- Plan and status: OpenCloud `/samvada/PLAN.md` (core instance, read first); keep own file `/samvada/samvada-app.md`.
  Wishes for the core go into a "Wünsche an den Kern" section there; the core instance reads it at session start.
- Decided (Friedrich, 10.12.): A) thin client against any core (`--url`, `--token`). B) own core as sidecar: DONE in
  src/core.js (core flags `--port 0 --ready-line --exit-on-stdin-eof`, see core docs/sidecar.md). The core is NOT bundled
  into the app installers: it is installed separately from its own packages (.deb / setup .exe / .pkg+.dmg, core repo
  `docs/install.md`, workflow `package`), and optionally run as a service on port 8000 with the script that comes with
  the package. Order for users: 1. core package, 2. (optional) service script, 3. samvada-app. The app finds the program
  via SAMVADA_CORE, PATH or the install places (src/core.js, knownCorePaths) and explains what to install when it is missing.
  Built with Electron around samvada-web (fetched into ui/); a local same-origin proxy (src/proxy.js) forwards /api and
  /ws to the core.
- Push to main for finished increments is allowed (working mode of 10.12.); no tags, no branch deletions from here.
- Test containers (Debian 13 LXC, port 8000): one 10.10.10.122, two .213, three .156, four .149. Test tokens are given
  by Friedrich in chat, never committed.
