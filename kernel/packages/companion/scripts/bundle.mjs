// Wraps the built binary into Ocean.app, with its icon (T-348 S5). Without a bundle macOS shows
// a generic icon for the bare binary. No Tauri CLI and nothing global: it copies the binary and
// the icon, writes the Info.plist and signs ad hoc.
//
//   node packages/companion/scripts/bundle.mjs                 bundle the release binary
//   node packages/companion/scripts/bundle.mjs --debug         bundle the debug binary
//   node packages/companion/scripts/bundle.mjs --out <folder>  put Ocean.app there
//                                                              (default src-tauri/target/bundle)
//   node packages/companion/scripts/bundle.mjs --version 1.2.3 stamp that version (a release)
//
// Build first: `node scripts/prepare.mjs` then `cargo build --release --features custom-protocol`
// in src-tauri (add --debug here for a plain `cargo build`). It does not install the app.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { infoPlist, microphoneText } from "./bundle-core.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = join(here, "src-tauri");
const args = process.argv.slice(2);
const at = args.indexOf("--out");
const out = resolve(
  at >= 0 ? (args[at + 1] ?? "") : join(tauri, "target", "bundle"),
);
if (at >= 0 && !args[at + 1]) {
  console.error("--out needs a folder");
  process.exit(2);
}

const conf = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
const versionAt = args.indexOf("--version");
const version = versionAt >= 0 ? args[versionAt + 1] : conf.version;
if (!version) {
  console.error("--version needs a value");
  process.exit(2);
}
const executable = "ocean-companion"; // the package name in Cargo.toml
const binary = join(
  tauri,
  "target",
  args.includes("--debug") ? "debug" : "release",
  executable,
);
const icon = join(tauri, "assets", "icon.icns");
for (const file of [binary, icon])
  if (!existsSync(file)) {
    console.error(
      `missing ${file}${file === binary ? ": build it first (see the header of this file)" : ""}`,
    );
    process.exit(1);
  }

const app = join(out, `${conf.productName}.app`);
rmSync(app, { recursive: true, force: true });
mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
copyFileSync(binary, join(app, "Contents", "MacOS", executable));
chmodSync(join(app, "Contents", "MacOS", executable), 0o755);
copyFileSync(icon, join(app, "Contents", "Resources", "icon.icns"));
writeFileSync(
  join(app, "Contents", "Info.plist"),
  infoPlist({
    name: conf.productName,
    identifier: conf.identifier,
    version,
    executable,
    icon: "icon",
    microphone: microphoneText(readFileSync(join(tauri, "Info.plist"), "utf8")),
  }),
);
const signed = spawnSync("codesign", ["--force", "--deep", "-s", "-", app], {
  stdio: "inherit",
});
if (signed.status !== 0) {
  console.error("codesign failed");
  process.exit(signed.status ?? 1);
}
console.log(app);
