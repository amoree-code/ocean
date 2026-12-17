// Assembles the Companion's front end: packages/companion/dist/ = web/* + the shared UI bundle.
//
//   node packages/companion/scripts/prepare.mjs            build dist/ (needed before cargo)
//   node packages/companion/scripts/prepare.mjs --build    also run `cargo build --features custom-protocol`
//
// The shared UI comes from packages/ui/build.mjs (dist/ui.js, dist/ui.css, dist/tokens.css, dist/risk.js and
// dist/actions.js). Nothing here
// reads or writes the API token: the Rust side holds it.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const ui = join(here, "..", "ui");
const out = join(here, "dist");

const run = (command, args, cwd) => {
  const done = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (done.status !== 0) {
    console.error(`${command} ${args.join(" ")} failed`);
    process.exit(done.status ?? 1);
  }
};

run(process.execPath, [join(ui, "build.mjs")], here);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const file of readdirSync(join(here, "web")))
  copyFileSync(join(here, "web", file), join(out, file));
for (const file of ["ui.js", "ui.css", "tokens.css", "risk.js", "actions.js"])
  copyFileSync(join(ui, "dist", file), join(out, file));
mkdirSync(join(out, "fonts"), { recursive: true });
for (const file of readdirSync(join(ui, "dist", "fonts")))
  copyFileSync(join(ui, "dist", "fonts", file), join(out, "fonts", file));
// The floating button draws the Ocean icon. As a script, because the page's CSP allows no
// fetch of its own files and an <img> cannot animate. The summon bar uses the file itself.
copyFileSync(join(ui, "avatars", "ocean.svg"), join(out, "ocean.svg"));
writeFileSync(
  join(out, "eye-art.js"),
  `globalThis.OceanEyeArt = ${JSON.stringify(readFileSync(join(ui, "avatars", "ocean.svg"), "utf8").trim())};\n`,
);
console.log(`companion front end -> ${out}`);

if (process.argv.includes("--build"))
  run(
    "cargo",
    ["build", "--features", "custom-protocol"],
    join(here, "src-tauri"),
  );
