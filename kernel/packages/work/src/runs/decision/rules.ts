import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { answeredQueue, type LedgerStore } from "./ledger.js";

// T-345 slice 4: learned rules. After the owner approves the same kind of action three times
// in a row, the engine proposes a rule as a Markdown file in `bridge/rules/`. Nothing changes
// until the owner accepts it once; from then on that shape no longer waits for him.
//
// A rule only ever waives low confidence. An action that is irreversible, spends money, reaches
// a new outside recipient or hits the pause switch is never made automatic by a rule: those
// four are the reasons the owner is asked at all, and "you approved it before" is not an answer
// to them. Because of that, only queue items whose single reason was low confidence count
// towards a rule.

export const RULE_THRESHOLD = 3;

type RuleStatus = "proposed" | "accepted" | "dismissed";

export type Rule = {
  id: string;
  status: RuleStatus;
  profile: string;
  op: string;
  waives: "low-confidence";
  approvals: number;
  proposedAt: string;
  acceptedAt: string | null;
};

// What `decide` needs from an accepted rule.
export type AcceptedRule = Pick<Rule, "id" | "profile" | "op" | "waives">;

const RULE_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;

function rulesDir(): string {
  return oceanPath(SYSTEM_DIR, "rules");
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function ruleId(profile: string, op: string): string {
  return `${slug(profile)}-${slug(op)}`;
}

function serialize(rule: Rule): string {
  return [
    "---",
    `id: ${rule.id}`,
    `status: ${rule.status}`,
    `profile: ${rule.profile}`,
    `op: ${rule.op}`,
    `waives: ${rule.waives}`,
    `approvals: ${rule.approvals}`,
    `proposed: ${rule.proposedAt}`,
    `accepted: ${rule.acceptedAt ?? ""}`,
    "---",
    "",
    `# Rule ${rule.id}`,
    "",
    `Profile \`${rule.profile}\` · action \`${rule.op}\`.`,
    "",
    `You approved this ${rule.approvals} times in a row. Once accepted, it runs on its own when the`,
    "only doubt is low confidence. It never waives irreversible, money, new outside recipient or",
    "the pause switch. Dismiss it, or set `status: dismissed`, to take it back.",
    "",
  ].join("\n");
}

function parseRule(source: string): Rule | null {
  const f = parseFrontmatter(source);
  if (!f.id || !RULE_ID.test(f.id) || !f.profile || !f.op) return null;
  if (f.waives !== "low-confidence") return null;
  if (
    f.status !== "proposed" &&
    f.status !== "accepted" &&
    f.status !== "dismissed"
  )
    return null;
  return {
    id: f.id,
    status: f.status,
    profile: f.profile,
    op: f.op,
    waives: "low-confidence",
    approvals: Number(f.approvals) || 0,
    proposedAt: f.proposed ?? "",
    acceptedAt: f.accepted ? f.accepted : null,
  };
}

function writeAtomic(file: string, content: string, flag?: "wx") {
  mkdirSync(path.dirname(file), { recursive: true });
  if (flag === "wx") {
    writeFileSync(file, content, { flag, mode: 0o600 });
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode: 0o600 });
  renameSync(temp, file);
}

// Sync on purpose: `routeAction` is sync and loads the rules on every write.
export function listRules(dir = rulesDir()): Rule[] {
  if (!existsSync(dir)) return [];
  const rules: Rule[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".md")) continue;
    try {
      const rule = parseRule(readFileSync(path.join(dir, name), "utf8"));
      // The file name is the id: a mismatched file is ignored, not trusted.
      if (rule && `${rule.id}.md` === name) rules.push(rule);
    } catch {}
  }
  return rules;
}

export function loadAcceptedRules(dir = rulesDir()): AcceptedRule[] {
  return listRules(dir)
    .filter((rule) => rule.status === "accepted")
    .map(({ id, profile, op, waives }) => ({ id, profile, op, waives }));
}

// Length of the current run of approvals per shape. A rejection, or an approval of an action
// that was queued for any other reason, ends the run.
function streaks(
  store: LedgerStore,
): Map<string, { profile: string; op: string; count: number }> {
  const map = new Map<string, { profile: string; op: string; count: number }>();
  for (const item of answeredQueue(store)) {
    const id = ruleId(item.action.profile, item.action.op);
    const only =
      item.reasons.length === 1 && item.reasons[0] === "low-confidence";
    const entry = map.get(id) ?? {
      profile: item.action.profile,
      op: item.action.op,
      count: 0,
    };
    entry.count = item.resolution === "approved" && only ? entry.count + 1 : 0;
    map.set(id, entry);
  }
  return map;
}

// Writes a proposal for every shape that reached the threshold and has no rule file yet (any
// status: a dismissed rule is not proposed again). Idempotent. Returns the new proposals.
export function proposeRules(
  store: LedgerStore,
  now = Date.now(),
  dir = rulesDir(),
): Rule[] {
  const created: Rule[] = [];
  for (const [id, run] of streaks(store)) {
    if (run.count < RULE_THRESHOLD || !RULE_ID.test(id)) continue;
    const rule: Rule = {
      id,
      status: "proposed",
      profile: run.profile,
      op: run.op,
      waives: "low-confidence",
      approvals: run.count,
      proposedAt: new Date(now).toISOString(),
      acceptedAt: null,
    };
    try {
      writeAtomic(path.join(dir, `${id}.md`), serialize(rule), "wx");
      created.push(rule);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return created;
}

// The owner's one decision on a proposal. Accept only works on a proposal; dismiss also
// revokes an accepted rule.
export function answerRule(
  id: string,
  answer: "accepted" | "dismissed",
  now = Date.now(),
  dir = rulesDir(),
): { ok: true; rule: Rule } | { ok: false; reason: string } {
  if (!RULE_ID.test(id)) return { ok: false, reason: "No such rule" };
  const rule = listRules(dir).find((entry) => entry.id === id);
  if (!rule) return { ok: false, reason: "No such rule" };
  if (rule.status === answer)
    return { ok: false, reason: `Already ${rule.status}` };
  if (answer === "accepted" && rule.status !== "proposed")
    return { ok: false, reason: `Rule is ${rule.status}, not proposed` };
  const next: Rule = {
    ...rule,
    status: answer,
    acceptedAt:
      answer === "accepted" ? new Date(now).toISOString() : rule.acceptedAt,
  };
  writeAtomic(path.join(dir, `${id}.md`), serialize(next));
  return { ok: true, rule: next };
}
