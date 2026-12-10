// What: put samvada-web's built files into ui/, which the app bundles and serves.
// Why:  the desktop app reuses samvada-web instead of a UI of its own (one UI for browser and desktop).
// How:  SAMVADA_WEB_DIST=<folder> copies a local build (e.g. ../samvada-web/dist); otherwise the release archive
//       samvada-web-dist.tar.gz is downloaded (SAMVADA_WEB_URL overrides the address) and unpacked with `tar`.
//       ui/SOURCE records where the files came from.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = path.join(ROOT, "ui");
const DEFAULT_URL = "https://github.com/ffuhrnew/samvada-web/releases/latest/download/samvada-web-dist.tar.gz";

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "samvada-ui-"));
  let source;
  if (process.env.SAMVADA_WEB_DIST) {
    source = path.resolve(process.env.SAMVADA_WEB_DIST);
    fs.cpSync(source, tmp, { recursive: true });
  } else {
    source = process.env.SAMVADA_WEB_URL || DEFAULT_URL;
    const r = await fetch(source, { redirect: "follow" });
    if (!r.ok) throw new Error(`download failed: ${r.status} ${source}`);
    const archive = path.join(os.tmpdir(), `samvada-web-${process.pid}.tar.gz`);
    fs.writeFileSync(archive, Buffer.from(await r.arrayBuffer()));
    execFileSync("tar", ["-xzf", archive, "-C", tmp]);
    fs.rmSync(archive);
  }
  if (!fs.existsSync(path.join(tmp, "index.html"))) throw new Error(`no index.html in ${source}`);
  fs.writeFileSync(path.join(tmp, "SOURCE"), `${source}\n${new Date().toISOString()}\n`);
  fs.rmSync(UI, { recursive: true, force: true });
  fs.cpSync(tmp, UI, { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`ui/ filled from ${source}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
