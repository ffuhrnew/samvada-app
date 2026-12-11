# Hand test checklist (per system: Windows, macOS, Linux)

Needs the installers of the core and of the app (release assets; unsigned, see the core's `docs/install.md`).

1. Install the core package. Start `samvada --version` in a terminal: it must print a version (0.1.0 or newer).
2. Install the app. Start it. The connect window opens.
3. Click "Start a local core on this computer". Expected: the chat window opens, the status shows the core's address.
   If the core is not found, the window must say what to install.
4. Close the app. Expected: no `samvada` process stays behind (Task Manager / `ps`).
5. Start the app again, connect to a remote core (`--url`, `--token` or the connect form). Expected: same as step 3.
6. Browse a node page twice. Expected: the second time shows "cached" (needs samvada-web with cache support), "Reload" fetches fresh.
7. Download progress and cancel. Hosting limits: a node offers files of at most 500 kB (the "Add a file" button refuses
   bigger ones with "File too large"); downloads from other nodes may be up to 10 MB (e.g. a file on a NomadNet node).
   Host a file of about 400-500 kB on node A (Node settings -> Add a file) and download it from node B over a slow link
   (LoRa, or a throttled TCP interface); on a fast link the transfer ends too quickly to cancel. Expected: a progress bar;
   "Cancel" stops it and shows "cancelled", not an error. On a fast link it is enough to see the download finish.
8. Send a message to a second node and receive the answer.

Write down for every step: system, version of core and app, passed / failed, error text.
