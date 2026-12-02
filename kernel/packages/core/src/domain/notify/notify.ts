// One notification port (T-344, 3c). Ocean tells the owner about three things only: something
// that needs them, a new recurring failure, a spend cap hit (plus the explicit "new client" offer).
// Everything else stays in `ocean health`. Quiet hours hold all of them back.

type NotifyKind = "needs-you" | "new-failure" | "spend-cap" | "client";

export type Notification = {
  kind: NotifyKind;
  title: string;
  body: string;
  subtitle?: string;
};

// The platform adapter: shows one notification, or throws when the platform refuses it.
export type NotifySender = (notification: Notification) => Promise<void>;

// Local clock times, "HH:MM". The window may cross midnight (22:00 to 07:00).
export type QuietHours = { start: string; end: string };

export type NotifyConfig = { quietHours?: QuietHours; muted?: NotifyKind[] };

export type NotifyResult = "sent" | "quiet" | "muted" | "failed";

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutes = (clock: string): number | null => {
  const match = CLOCK.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

// A window that is missing, malformed or empty (start = end) is never quiet.
export function isQuiet(now: Date, quiet?: QuietHours): boolean {
  if (!quiet) return false;
  const start = minutes(quiet.start);
  const end = minutes(quiet.end);
  if (start === null || end === null || start === end) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  return start < end ? at >= start && at < end : at >= start || at < end;
}

// Applies the rules, then hands the notification to the adapter. Never throws: a refused
// notification must not fail the work that raised it.
export async function notify(
  notification: Notification,
  deps: { send: NotifySender; config?: NotifyConfig; now?: Date },
): Promise<NotifyResult> {
  const { config = {}, now = new Date() } = deps;
  if (config.muted?.includes(notification.kind)) return "muted";
  if (isQuiet(now, config.quietHours)) return "quiet";
  try {
    await deps.send(notification);
    return "sent";
  } catch {
    return "failed";
  }
}
