// Talking with Ocean (T-347 S7v talk): the conversation kept between turns, the body sent to
// `POST /talk`, and what a reply means for the screen. Pure, so node tests cover it; the eye
// (voice) and the summon bar (typing) both use it.
(() => {
  const HISTORY_MAX = 12;
  // A pause this long starts a new conversation: "continue" then means nothing stale.
  const IDLE_MS = 10 * 60_000;
  const TEXT_MAX = 2000;

  function conversation() {
    return { turns: [], at: 0 };
  }

  // The request for one turn, or null when there is nothing to send.
  function request(conv, text, now = Date.now()) {
    const clean = String(text ?? "")
      .trim()
      .slice(0, TEXT_MAX);
    if (!clean) return null;
    if (now - conv.at > IDLE_MS) conv.turns = [];
    return { text: clean, history: conv.turns.slice(-HISTORY_MAX) };
  }

  function remember(conv, text, say, now = Date.now()) {
    conv.turns.push({ role: "user", text }, { role: "ocean", text: say });
    conv.turns = conv.turns.slice(-HISTORY_MAX);
    conv.at = now;
  }

  const REASONS = {
    auth: "Ocean could not reach the model. Sign in to Claude Code.",
    timeout: "The answer took too long.",
    unavailable: "Claude Code is not installed.",
  };

  // Lines the eye says itself in a session.
  const LINES = {
    onIt: "On it.",
    declined: "Okay, I won't.",
    bye: "Okay, talk later.",
    done: "Done.",
    failed: "It did not work.",
    byHand: "This one needs your hand: press Approve.",
    hint: "Listening. Say thanks to finish.",
  };

  const TOO_OLD =
    "This Ocean is too old to talk. Update it and restart the service.";
  const NO_ANSWER = "No answer came back.";
  // Every message replyStep can return, for the translation check.
  const MESSAGES = [
    ...Object.values(REASONS),
    ...Object.values(LINES),
    TOO_OLD,
    NO_ANSWER,
    "Ocean is not reachable",
    "Ocean is paused",
  ];

  // { kind: "answer", say, action } or { kind: "error", message }.
  function replyStep(reply) {
    const json = reply?.json ?? {};
    if (reply?.ok && typeof json.say === "string")
      return {
        kind: "answer",
        say: json.say,
        action: typeof json.action === "string" ? json.action : null,
        risky: json.risky === true,
      };
    if (!reply || reply.status === 0)
      return { kind: "error", message: "Ocean is not reachable" };
    if (reply.status === 423)
      return { kind: "error", message: "Ocean is paused" };
    if (reply.status === 404)
      return {
        kind: "error",
        message: TOO_OLD,
      };
    if (reply.status === 502)
      return {
        kind: "error",
        message: REASONS[json.reason] || NO_ANSWER,
      };
    return { kind: "error", message: json.error || `HTTP ${reply.status}` };
  }

  // ---- the voice session (S7v session): words matched here, on the Mac, never by the model.

  // Lowercase, no diacritics, tatweel or punctuation, one alef and one heh: the same folding the
  // wake word uses, so "إي" and "اي" are one word.
  function words(text) {
    return String(text ?? "")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/[^\p{L}\p{N}'\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
  }

  const YES = new Set(
    "yes yeah yep yup sure ok okay go please proceed ای اي ايه ايي ايوه ايوا نعم اكيد تمام اوكي يلا سويها سوي امشي صح زين موافق".split(
      " ",
    ),
  );
  const NO = new Set(
    "no nope nah don't dont cancel stop wait لا لاء لع لالا كلا بطل الغي الغيها كنسل ماريد متسوي لاتسوي انتظر".split(
      " ",
    ),
  );
  // A yes or no is short; anything longer is a new request, not an answer.
  const ANSWER_WORDS = 5;

  // "yes", "no" or null. A short line: a no anywhere wins ("no, don't" / "لا لا"). A longer line
  // counts only when it opens with the answer ("yes, show me all of them"): the first try of a
  // spoken yes was missed as a new request (2026-12-05).
  const OPENING_MAX = 12;
  // Only plain answers open a longer line: "ok so what…" and "wait, what is…" are requests.
  const OPENING_YES = new Set(
    "yes yeah yep yup sure ای اي ايه ايوه ايوا نعم اكيد سويها".split(" "),
  );
  const OPENING_NO = new Set("no nope nah لا لاء كلا".split(" "));
  function consent(text) {
    const w = words(text);
    if (!w.length) return null;
    if (w.length <= ANSWER_WORDS) {
      if (w.some((x) => NO.has(x))) return "no";
      if (w.some((x) => YES.has(x))) return "yes";
      return null;
    }
    if (w.length > OPENING_MAX) return null;
    if (OPENING_NO.has(w[0])) return "no";
    if (OPENING_YES.has(w[0])) return "yes";
    return null;
  }

  const BYE_WORDS = new Set(
    "thanks thank bye goodbye enough خلصنا خلص شكرا مشكور مشكوره باي كافي يكفي".split(
      " ",
    ),
  );
  const BYE_PHRASES = [
    "that's all",
    "thats all",
    "that is all",
    "مع السلامه",
    "بس هذا",
  ];

  // Whether a short line ends the session ("thanks", "خلصنا", "that's all"). Four words at most:
  // "thanks, now check my tasks" is a request.
  const BYE_MAX = 4;
  function goodbye(text) {
    const w = words(text);
    if (!w.length || w.length > BYE_MAX) return false;
    const line = w.join(" ");
    return (
      w.some((x) => BYE_WORDS.has(x)) ||
      BYE_PHRASES.some((p) => line.includes(p))
    );
  }

  // A second guard after the model's own `risky`: these words keep an action off the spoken yes.
  const RISKY =
    /\b(delete|remove|erase|wipe|drop|rm|overwrite|reset|force|push|merge|deploy|publish|release|send|email|e-mail|mail|message|post|reply|tweet|pay|buy|order|transfer|refund|invite|uninstall|revoke|close)\b/i;
  function riskyAction(action) {
    return RISKY.test(String(action ?? ""));
  }

  // An agent's answer as a short spoken line: no markdown, the first sentences up to ~300 chars.
  const SPOKEN_MAX = 300;
  function spoken(answer) {
    const plain = String(answer ?? "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(#+|[-*+]|\d+\.)\s+/gm, "")
      .replace(/[*_>|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain.length <= SPOKEN_MAX) return plain;
    const sentences = plain.match(/[^.!?؟]+[.!?؟]+/g) || [];
    let out = "";
    for (const s of sentences) {
      if ((out + s).length > SPOKEN_MAX) break;
      out += s;
    }
    return (out || `${plain.slice(0, SPOKEN_MAX - 1)}…`).trim();
  }

  // What is left to say of `say` once the streamed sentences in `spoken` were said (T-347 S7v D
  // part 2): the end that they did not cover, or nothing when the reply does not begin with them
  // (better a gap than saying it twice).
  function unspoken(say, spoken) {
    const flat = (t) =>
      String(t ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const all = flat(say);
    const done = flat(spoken);
    if (!done) return all;
    return all.startsWith(done) ? all.slice(done.length).trim() : "";
  }

  // A spoken yes waits this long; after that "yes" is just a word again.
  const PENDING_MS = 60_000;

  // One of LINES in the language the owner just used (not the screen's): `ar` is the Arabic
  // table keyed by English.
  function lineIn(key, heardText, ar) {
    const line = LINES[key] ?? key;
    return lang(heardText) === "ar" ? (ar?.[line] ?? line) : line;
  }

  // Long answers are shown whole and stay up longer; about 15 characters a second, 6 to 40 s.
  function bubbleMs(text) {
    return Math.min(40_000, Math.max(6000, String(text).length * 70));
  }

  // Arabic letters mean the line is Arabic; the voice picks its runs itself, this is only the
  // fallback for a line without letters.
  const lang = (text) => (/[؀-ۿ]/.test(String(text)) ? "ar" : "en");

  const api = {
    HISTORY_MAX,
    IDLE_MS,
    REASONS,
    MESSAGES,
    conversation,
    request,
    remember,
    replyStep,
    bubbleMs,
    lang,
    words,
    consent,
    goodbye,
    riskyAction,
    spoken,
    unspoken,
    PENDING_MS,
    LINES,
    lineIn,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanTalk = api;
})();
