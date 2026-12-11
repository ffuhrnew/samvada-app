# Hand test checklist (per system: Windows, macOS, Linux)

Needs the installers of the core and of the app (release assets; unsigned, see the core's `docs/install.md`).

1. Install the core package. Start `samvada --version` in a terminal: it must print a version (0.1.0 or newer).
2. Install the app. Start it. The connect window opens.
3. Click "Start a local core on this computer". Expected: the chat window opens, the status shows the core's address.
   If the core is not found, the window must say what to install.
4. Close the app. Expected: no `samvada` process stays behind (Task Manager / `ps`).
5. Start the app again, connect to a remote core (`--url`, `--token` or the connect form). Expected: same as step 3.
6. Browse a node page twice. Expected: the second time shows "cached" (needs samvada-web with cache support), "Reload" fetches fresh.
7. Download a larger file from a node. Expected: a progress bar; "Cancel" stops it and shows "cancelled", not an error.
8. Send a message to a second node and receive the answer.

Write down for every step: system, version of core and app, passed / failed, error text.
