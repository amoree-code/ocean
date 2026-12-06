// Approvals and summon core (T-347 S6): which surface a new queue item goes to, quiet hours,
// risk, confirm level, and how an /ask reply reads. No DOM and no Tauri, so it runs under Node.
(() => {
  // "HH:MM" -> minutes after midnight, or null.
  function minutes(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm ?? ""));
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    return h < 24 && min < 60 ? h * 60 + min : null;
  }

  // Inside [from, to): wraps past midnight when from > to. Equal ends mean no quiet time.
  function inQuiet(date, from, to) {
    const a = minutes(from);
    const b = minutes(to);
    if (a === null || b === null || a === b) return false;
    const now = date.getHours() * 60 + date.getMinutes();
    return a < b ? now >= a && now < b : now >= a || now < b;
  }

  // Where a new item shows: "card", "banner" or "none". Quiet hours hold back both; the item
  // still waits in the dashboard and the card opens from its shortcut.
  function route(get, date) {
    if (
      get("approvals.quiet") &&
      inQuiet(date, get("approvals.quietFrom"), get("approvals.quietTo"))
    )
      return "none";
    if (get("approvals.card")) return "card";
    if (get("approvals.banner")) return "banner";
    return "none";
  }

  // The same signals the dashboard's NEEDS YOU card marks in red, from the shared table in
  // packages/ui/src/risk.js (dist/risk.js in the app, ui.js in the dashboard window).
  // Under Node, loading the file sets globalThis.OceanRisk (packages/ui is an ES module scope).
  if (!globalThis.OceanRisk && typeof require === "function")
    require("../../ui/src/risk.js");
  if (!globalThis.OceanActions && typeof require === "function")
    require("../../ui/src/actions.js");
  const R = globalThis.OceanRisk;
  const Actions = globalThis.OceanActions;
  const risks = (item) => R.risks(item);

  const risky = (item) => risks(item).length > 0;

  // "never" / "risky" (default) / "always": whether Approve needs a hold to confirm.
  function needsConfirm(level, item) {
    if (level === "never") return false;
    if (level === "always") return true;
    return risky(item);
  }

  const itemId = (item) => String(item?.actionId ?? "");

  // Items not seen before, in queue order. `seen` is a Set of ids; it is updated.
  function fresh(seen, items) {
    const out = [];
    for (const item of items ?? []) {
      const id = itemId(item);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(item);
      }
    }
    return out;
  }

  function describe(item) {
    const a = item?.action ?? {};
    return {
      id: itemId(item),
      title: [a.op, a.target].filter(Boolean).join(" → ") || itemId(item),
      profile: a.profile || "",
      risks: risks(item),
    };
  }

  // The hub's lists (Rust HubLists, the one reader of /queue and /runs) and its state -> what
  // the card and the eye popover show. Old lists are not trusted once the link is down.
  function fromHub(lists, state) {
    const live = state?.connection === "live";
    const queue = Array.isArray(lists?.queue) ? lists.queue : null;
    return {
      reachable: live && queue !== null,
      items: live && queue ? queue : [],
      running: live && Array.isArray(lists?.running) ? lists.running : null,
    };
  }

  // The items left once `item` is gone (approved or rejected here, before the hub reads again).
  const without = (items, item) =>
    (items ?? []).filter((i) => itemId(i) !== itemId(item));

  // New queue items to announce, from the hub's queue list. The first list the window sees only
  // marks what was already waiting, so items there at launch do not pop up. `memo` is
  // { seen: Set, primed: false } and is updated.
  function arrivals(memo, queue) {
    if (!Array.isArray(queue)) return [];
    const added = fresh(memo.seen, queue);
    if (memo.primed) return added;
    memo.primed = true;
    return [];
  }

  // Approve or reject a queue item through the shared action (packages/ui/src/actions.js), the
  // same call the dashboard's buttons make. -> { ok, op, error }
  const decide = (request, item, op) => Actions.run(request, op, itemId(item));

  // What the card and the eye popover say after decide(): { text, arg } for T(text, arg).
  // A failure with no answer from the API has arg null; the caller shows its own "no answer".
  function decideNote(result) {
    if (result?.ok)
      return { text: result.op === "approve" ? "Approved" : "Rejected" };
    return { text: "Failed: {0}", arg: result?.error ?? null };
  }

  // A POST /ask reply -> what the summon bar shows next.
  function askStep(reply) {
    const json = reply?.json ?? {};
    if (reply?.status === 428)
      return {
        kind: "confirm",
        profile: json.profile || "",
        why: Array.isArray(json.why)
          ? json.why.join("; ")
          : String(json.why ?? ""),
      };
    if (reply?.ok)
      return {
        kind: "done",
        profile: json.profile || "",
        status: json.status || "",
        sessionId: json.sessionId || "",
        answer: typeof json.answer === "string" ? json.answer : "",
      };
    if (!reply || reply.status === 0)
      return { kind: "error", message: "Ocean is not reachable" };
    if (reply.status === 409 && json.off === true)
      return { kind: "error", message: "AI is off" };
    return { kind: "error", message: json.error || `HTTP ${reply.status}` };
  }

  const PROMPT_MAX = 8000;
  // The text to send, or null when there is nothing to send.
  function cleanPrompt(text) {
    const t = String(text ?? "").trim();
    return t ? t.slice(0, PROMPT_MAX) : null;
  }

  const api = {
    minutes,
    inQuiet,
    route,
    risks,
    risky,
    needsConfirm,
    fresh,
    describe,
    decide,
    decideNote,
    fromHub,
    without,
    arrivals,
    askStep,
    cleanPrompt,
    PROMPT_MAX,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanApprovals = api;
})();
