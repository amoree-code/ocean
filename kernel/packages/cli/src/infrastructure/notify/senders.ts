import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  Notification,
  NotifySender,
} from "@ocean/core/domain/notify/notify.js";

// The platform adapters behind the notify port (T-344, 3c). macOS today; the companion app
// replaces it later without touching a caller.

type Run = (command: string, args: string[]) => Promise<unknown>;
const runCommand: Run = (command, args) => promisify(execFile)(command, args);

// AppleScript string literal: backslash and double quote escaped.
const appleString = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

// PowerShell single-quoted string: a quote is doubled.
const powershellString = (text: string) => `'${text.replaceAll("'", "''")}'`;

const macos =
  (run: Run): NotifySender =>
  async ({ title, subtitle, body }: Notification) => {
    await run("osascript", [
      "-e",
      `display notification ${appleString(body)} with title ${appleString(title)}${subtitle ? ` subtitle ${appleString(subtitle)}` : ""}`,
    ]);
  };

const linux =
  (run: Run): NotifySender =>
  async ({ title, subtitle, body }: Notification) => {
    await run("notify-send", [
      "--app-name=Ocean",
      "--",
      subtitle ? `${title}: ${subtitle}` : title,
      body,
    ]);
  };

// A toast through the WinRT API that ships with Windows 10 and later; no module to install.
const windows =
  (run: Run): NotifySender =>
  async ({ title, subtitle, body }: Notification) => {
    const heading = subtitle ? `${title}: ${subtitle}` : title;
    await run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
        "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
        "$text = $xml.GetElementsByTagName('text')",
        `$text.Item(0).AppendChild($xml.CreateTextNode(${powershellString(heading)})) | Out-Null`,
        `$text.Item(1).AppendChild($xml.CreateTextNode(${powershellString(body)})) | Out-Null`,
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Ocean').Show([Windows.UI.Notifications.ToastNotification]::new($xml))",
      ].join("; "),
    ]);
  };

export function notifySender(
  platform: NodeJS.Platform = process.platform,
  run: Run = runCommand,
): NotifySender {
  if (platform === "darwin") return macos(run);
  if (platform === "win32") return windows(run);
  return linux(run);
}
