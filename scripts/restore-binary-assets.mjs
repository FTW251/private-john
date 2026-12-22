// Restore binary assets that travel in the repo as base64 text files.
// The push route used for this fork only supports UTF-8 text files, so the
// Windows build icons, platform logos, notification sounds and browser
// extension icons live in assets-base64/*.b64 with a manifest. CI runs this
// before building; locally it is a no-op for files that already match.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const manifest = JSON.parse(readFileSync("assets-base64/manifest.json", "utf8"));
let restored = 0;
for (const entry of manifest) {
  const data = Buffer.from(readFileSync(entry.b64, "utf8"), "base64");
  const sha = createHash("sha256").update(data).digest("hex");
  if (sha !== entry.sha256 || data.length !== entry.bytes) {
    throw new Error(`base64 asset mismatch: ${entry.path}`);
  }
  if (existsSync(entry.path)) {
    const current = readFileSync(entry.path);
    if (createHash("sha256").update(current).digest("hex") === entry.sha256) continue;
  }
  mkdirSync(dirname(entry.path), { recursive: true });
  writeFileSync(entry.path, data);
  restored += 1;
  console.log(`restored ${entry.path} (${entry.bytes} bytes)`);
}
console.log(`binary assets ok: ${manifest.length} in manifest, ${restored} restored`);
