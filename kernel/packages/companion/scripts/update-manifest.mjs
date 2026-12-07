// Writes latest.json beside the signed archive, for the release (T-354).
//
//   node packages/companion/scripts/update-manifest.mjs <archive> <version> <owner/repo>
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { updateManifest } from "./bundle-core.mjs";

const [archive, version, repo] = process.argv.slice(2);
if (!archive || !version || !repo) {
  console.error("usage: update-manifest.mjs <archive> <version> <owner/repo>");
  process.exit(2);
}
const manifest = updateManifest({
  version,
  signature: readFileSync(`${archive}.sig`, "utf8"),
  url: `https://github.com/${repo}/releases/download/v${version}/${basename(archive)}`,
  date: new Date().toISOString(),
});
writeFileSync(
  join(dirname(archive), "latest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
