import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { widgetView, sizeOf } = createRequire(import.meta.url)(
  "../web/widget-core.js",
);

const live = (over = {}) => ({
  connection: "live",
  needs_you: 0,
  paused: false,
  running: 0,
  ...over,
});
const queued = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    action: { op: "task.complete", target: `T-${i}` },
  }));

test("an unknown size is medium", () => {
  assert.equal(sizeOf("huge"), "medium");
  assert.equal(sizeOf("small"), "small");
});

test("each size lists as many waiting items as it has room for", () => {
  const lists = { queue: queued(5), running: [] };
  const hub = live({ needs_you: 5 });
  assert.equal(widgetView(hub, lists, "small").items.length, 0);
  assert.equal(widgetView(hub, lists, "medium").items.length, 1);
  const large = widgetView(hub, lists, "large");
  assert.equal(large.items.length, 3);
  assert.equal(large.more, 2);
  assert.equal(large.count, 5);
  assert.equal(large.state, "needs-you");
});

test("running comes from the runs list and names the first run", () => {
  const view = widgetView(
    live({ running: 1 }),
    { queue: [], running: [{ label: "scholarship-watch" }, { taskId: "T-1" }] },
    "large",
  );
  assert.equal(view.running, 2);
  assert.equal(view.runningName, "scholarship-watch");
  assert.equal(view.state, "working");
});

test("when Ocean is not reachable nothing old is shown", () => {
  const lists = { queue: queued(3), running: [{ label: "x" }] };
  const view = widgetView({ connection: "offline" }, lists, "large");
  assert.equal(view.state, "offline");
  assert.equal(view.reachable, false);
  assert.equal(view.count, 0);
  assert.deepEqual(view.items, []);
  assert.equal(view.running, null);
});

test("a list never read is unknown, not zero", () => {
  const view = widgetView(live(), { queue: null, running: null }, "medium");
  assert.equal(view.running, null);
  assert.equal(view.reachable, false);
});
