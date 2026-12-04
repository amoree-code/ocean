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

  // The same signals the dashboard's NEEDS YOU card marks in red.
  function risks(item) {
    const a = item?.action ?? {};
    const out = [];
    if (!a.reversible) out.push("Cannot be undone");
    if (a.money) out.push("Moves money");
    if (a.newRecipient) out.push("New recipient");
    if ((a.confidence ?? 1) < 0.7) out.push("Low confidence");
    return out;
  }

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
    askStep,
    cleanPrompt,
    PROMPT_MAX,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanApprovals = api;
})();
