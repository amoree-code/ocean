import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const K = require("../web/talk-core.js");
const P = require("../web/presence-core.js");

test("a request carries the last turns and nothing when the text is empty", () => {
  const c = K.conversation();
  assert.equal(K.request(c, "   "), null);
  assert.deepEqual(K.request(c, " hi ", 1000), { text: "hi", history: [] });
  for (let i = 0; i < 10; i++) K.remember(c, `q${i}`, `a${i}`, 1000);
  const body = K.request(c, "next", 2000);
  assert.equal(body.history.length, K.HISTORY_MAX);
  assert.deepEqual(body.history.at(-1), { role: "ocean", text: "a9" });
});

test("a long pause starts a new conversation", () => {
  const c = K.conversation();
  K.remember(c, "q", "a", 1000);
  assert.equal(K.request(c, "again", 1000 + K.IDLE_MS + 1).history.length, 0);
});

test("replies become an answer or a plain error", () => {
  const ok = { ok: true, status: 200, json: { say: "تمام", action: null } };
  assert.deepEqual(K.replyStep(ok), {
    kind: "answer",
    say: "تمام",
    action: null,
    risky: false,
  });
  const act = {
    ok: true,
    status: 200,
    json: { say: "x", action: "List tasks" },
  };
  assert.equal(K.replyStep(act).action, "List tasks");
  assert.equal(
    K.replyStep({ ...act, json: { ...act.json, risky: true } }).risky,
    true,
  );
  assert.equal(K.replyStep({ status: 0 }).message, "Ocean is not reachable");
  assert.equal(
    K.replyStep({ status: 423, json: {} }).message,
    "Ocean is paused",
  );
  assert.equal(K.replyStep({ status: 404, json: {} }).kind, "error");
  assert.equal(
    K.replyStep({ status: 502, json: { reason: "auth" } }).message,
    K.REASONS.auth,
  );
  assert.equal(
    K.replyStep({ status: 502, json: {} }).message,
    "No answer came back.",
  );
});

test("bubbles stay up longer for longer answers, within limits", () => {
  assert.equal(K.bubbleMs("hi"), 6000);
  assert.equal(K.bubbleMs("x".repeat(200)), 14000);
  assert.equal(K.bubbleMs("x".repeat(5000)), 40000);
});

test("Arabic letters pick the Arabic voice for a line without other cues", () => {
  assert.equal(K.lang("شلونك"), "ar");
  assert.equal(K.lang("hello"), "en");
});

test("the eye is thinking while it waits, and talking beats thinking", () => {
  const hub = { connection: "live", needs_you: 0 };
  assert.equal(P.eyeState(hub, { thinking: true }).state, "thinking");
  assert.equal(
    P.eyeState(hub, { thinking: true, speaking: true }).state,
    "speaking",
  );
  assert.equal(
    P.eyeState(hub, { thinking: true, listening: true }).state,
    "listening",
  );
});

test("a spoken yes or no is matched on the Mac, in Arabic and English", () => {
  for (const yes of [
    "yes",
    "Yeah, go ahead.",
    "ok",
    "إي",
    "اي سويها",
    "ايوه",
    "تمام",
    "نعم",
  ])
    assert.equal(K.consent(yes), "yes", yes);
  for (const no of [
    "no",
    "No, don't.",
    "cancel",
    "لا",
    "لا لا",
    "لا تسويها",
    "بطل",
  ])
    assert.equal(K.consent(no), "no", no);
  // A longer line counts when it opens with the answer; otherwise it is a new request.
  assert.equal(K.consent("Yes, please show me all of my open tasks"), "yes");
  assert.equal(K.consent("لا، خليها لباچر أحسن شي"), "no");
  assert.equal(K.consent("so what is on my list for this week please"), null);
  assert.equal(K.consent("ok so what is on my list for this week"), null);
  assert.equal(K.consent("wait, what is on my list this week"), null);
  assert.equal(K.consent("what time is it"), null);
  assert.equal(K.consent(""), null);
});

test("a short goodbye ends the session; a request with thanks in it does not", () => {
  for (const bye of [
    "thanks",
    "Thank you!",
    "that's all",
    "خلصنا",
    "شكراً",
    "مع السلامة",
    "باي",
  ])
    assert.equal(K.goodbye(bye), true, bye);
  for (const not of [
    "what is due today",
    "thanks, now check my open tasks",
    "بس شوفلي المهام",
    "",
  ])
    assert.equal(K.goodbye(not), false, not);
});

test("risky words keep an action off the spoken yes", () => {
  assert.equal(K.riskyAction("Delete the old drafts folder"), true);
  assert.equal(K.riskyAction("Send Sara the report by email"), true);
  assert.equal(K.riskyAction("git push the branch"), true);
  assert.equal(K.riskyAction("List my open tasks"), false);
  assert.equal(K.riskyAction("Summarize today's notes"), false);
});

test("an agent's answer becomes a short spoken line", () => {
  assert.equal(
    K.spoken("## Tasks\n- **T-1** open\n- [T-2](x) done\n```\ncode\n```"),
    "Tasks T-1 open T-2 done",
  );
  const long = "First sentence here. ".repeat(30);
  const line = K.spoken(long);
  assert.ok(line.length <= 300 && line.endsWith("."), line);
  assert.equal(K.spoken(null), "");
});

test("the eye's own lines follow the language the owner spoke", () => {
  const ar = { "On it.": "تمام، دا أسويها." };
  assert.equal(K.lineIn("onIt", "إي سويها", ar), "تمام، دا أسويها.");
  assert.equal(K.lineIn("onIt", "yes do it", ar), "On it.");
});

test("unspoken: only the end that the streamed sentences did not say", () => {
  assert.equal(K.unspoken("One. Two.", ""), "One. Two.");
  assert.equal(K.unspoken("One.  Two.", "One. Two."), "");
  assert.equal(
    K.unspoken(
      "هلا. شلونك؟ This one needs your hand: press Approve.",
      "هلا.\nشلونك؟",
    ),
    "This one needs your hand: press Approve.",
  );
  // A reply that does not begin with what was said: nothing is said twice.
  assert.equal(K.unspoken("Something else.", "One."), "");
});
