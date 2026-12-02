import assert from "node:assert/strict";
import test from "node:test";
import { isQuiet, notify } from "@ocean/core/domain/notify/notify.js";
import { notifySender } from "../dist/infrastructure/notify/senders.js";

// T-344 (3c): one notify port, rules and quiet hours, one adapter per platform.

const at = (hour, minute = 0) => new Date(2026, 11, 1, hour, minute);
const NIGHT = { start: "22:00", end: "07:00" };
const note = {
  kind: "new-failure",
  title: "Ocean",
  subtitle: "A \"b\" 'c'",
  body: "Triage it",
};

test("quiet hours: a window across midnight, a same-day window, and bad input never silences", () => {
  assert.equal(isQuiet(at(23), NIGHT), true);
  assert.equal(isQuiet(at(6, 59), NIGHT), true);
  assert.equal(isQuiet(at(7), NIGHT), false);
  assert.equal(isQuiet(at(21, 59), NIGHT), false);
  assert.equal(isQuiet(at(13), { start: "12:00", end: "14:00" }), true);
  assert.equal(isQuiet(at(14), { start: "12:00", end: "14:00" }), false);
  assert.equal(isQuiet(at(3), undefined), false);
  assert.equal(isQuiet(at(3), { start: "22:00", end: "22:00" }), false);
  assert.equal(isQuiet(at(3), { start: "late", end: "07:00" }), false);
});

test("notify sends, holds back in quiet hours or when muted, and never throws", async () => {
  const sent = [];
  const send = async (n) => sent.push(n);
  assert.equal(await notify(note, { send, now: at(12) }), "sent");
  assert.equal(
    await notify(note, { send, config: { quietHours: NIGHT }, now: at(23) }),
    "quiet",
  );
  assert.equal(
    await notify(note, {
      send,
      config: { muted: ["new-failure"] },
      now: at(12),
    }),
    "muted",
  );
  assert.equal(
    await notify(note, {
      send: async () => {
        throw new Error("denied");
      },
      now: at(12),
    }),
    "failed",
  );
  assert.equal(sent.length, 1);
});

test("each platform adapter builds its own command with the text escaped", async () => {
  const calls = [];
  const run = async (command, args) => calls.push([command, ...args]);
  await notifySender("darwin", run)(note);
  await notifySender("linux", run)(note);
  await notifySender("win32", run)(note);
  const [mac, nix, win] = calls;
  assert.equal(mac[0], "osascript");
  assert.match(mac[2], /subtitle "A \\"b\\" 'c'"/);
  assert.match(mac[2], /^display notification "Triage it" with title "Ocean"/);
  assert.deepEqual(nix, [
    "notify-send",
    "--app-name=Ocean",
    "--",
    "Ocean: A \"b\" 'c'",
    "Triage it",
  ]);
  assert.equal(win[0], "powershell");
  assert.match(win[4], /CreateTextNode\('Ocean: A "b" ''c'''\)/);
});
