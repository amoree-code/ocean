import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  infoPlist,
  microphoneText,
  updateManifest,
} from "../scripts/bundle-core.mjs";

const tauri = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
const conf = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
const source = readFileSync(join(tauri, "Info.plist"), "utf8");

// T-348 S5: the app bundle's Info.plist.
test("the bundle plist names the icon, the identifier and the microphone reason", () => {
  const plist = infoPlist({
    name: conf.productName,
    identifier: conf.identifier,
    version: conf.version,
    executable: "ocean-companion",
    icon: "icon",
    microphone: microphoneText(source),
  });
  const value = (key) =>
    new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(
      plist,
    )?.[1];
  assert.equal(value("CFBundleIconFile"), "icon");
  assert.equal(value("CFBundleIdentifier"), "iq.starsphere.ocean.companion");
  assert.equal(value("CFBundleExecutable"), "ocean-companion");
  assert.equal(value("CFBundleName"), "Ocean");
  assert.equal(value("CFBundlePackageType"), "APPL");
  assert.equal(value("CFBundleShortVersionString"), conf.version);
  assert.match(
    value("NSMicrophoneUsageDescription"),
    /Ocean listens while you hold the talk keys, and while you record a meeting/,
  );
  assert.match(plist, /<key>NSHighResolutionCapable<\/key>\s*<true\/>/);
});

test("the bundle reads the executable name and icon the repo really has", () => {
  const cargo = readFileSync(join(tauri, "Cargo.toml"), "utf8");
  assert.match(cargo, /^name = "ocean-companion"$/m);
  assert.ok(conf.bundle.icon.includes("assets/icon.icns"));
  assert.equal(
    readFileSync(join(tauri, "assets", "icon.icns"))
      .subarray(0, 4)
      .toString(),
    "icns",
  );
});

test("text is escaped and a plist without the microphone key is refused", () => {
  const plist = infoPlist({
    name: "A & <B>",
    identifier: "x.y",
    version: "1",
    executable: "e",
    icon: "icon",
    microphone: "why",
  });
  assert.match(plist, /A &amp; &lt;B&gt;/);
  assert.throws(
    () => microphoneText("<plist></plist>"),
    /NSMicrophoneUsageDescription/,
  );
});

test("the update manifest names the Apple silicon archive and refuses no signature", () => {
  const input = {
    version: "1.2.3",
    signature: "abc\n",
    url: "https://example.test/a.tar.gz",
    date: "2026-01-01T00:00:00.000Z",
  };
  assert.deepEqual(updateManifest(input), {
    version: "1.2.3",
    pub_date: input.date,
    platforms: { "darwin-aarch64": { signature: "abc", url: input.url } },
  });
  assert.throws(
    () => updateManifest({ ...input, signature: " \n" }),
    /no signature/,
  );
});
