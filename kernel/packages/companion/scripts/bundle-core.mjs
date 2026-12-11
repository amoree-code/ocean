// The pure part of bundle.mjs (T-348 S5): what goes in the app's Info.plist. Kept apart so a test
// can read it without building anything.

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

// The microphone sentence lives once, in src-tauri/Info.plist (the dev binary reads it from
// there); the bundle reuses it so the two never differ.
export function microphoneText(plistSource) {
  const found =
    /<key>NSMicrophoneUsageDescription<\/key>\s*<string>([\s\S]*?)<\/string>/.exec(
      plistSource,
    );
  if (!found)
    throw new Error("src-tauri/Info.plist has no NSMicrophoneUsageDescription");
  return found[1];
}

// `microphone` is already XML text, as it was read from the plist source.
export function infoPlist({
  name,
  identifier,
  version,
  executable,
  icon,
  microphone,
}) {
  const entry = (key, value) =>
    `  <key>${key}</key>\n  <string>${escapeHtml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entry("CFBundleIdentifier", identifier)}
${entry("CFBundleName", name)}
${entry("CFBundleDisplayName", name)}
${entry("CFBundleExecutable", executable)}
${entry("CFBundleIconFile", icon)}
${entry("CFBundlePackageType", "APPL")}
${entry("CFBundleShortVersionString", version)}
${entry("CFBundleVersion", version)}
${entry("LSMinimumSystemVersion", "12.0")}
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>${microphone}</string>
</dict>
</plist>
`;
}

// The file the app's updater reads (T-354). `signature` is the text of the `.sig` file.
export function updateManifest({ version, signature, url, date }) {
  if (!signature.trim()) throw new Error("the update has no signature");
  return {
    version,
    pub_date: date,
    platforms: {
      "darwin-aarch64": { signature: signature.trim(), url },
    },
  };
}
