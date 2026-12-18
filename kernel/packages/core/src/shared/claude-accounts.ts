import { readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "./fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "./paths.js";

// The Claude accounts signed in on this machine (T-367, P2). Claude Desktop keeps no account
// list of its own to read, so they are inferred from `plugin-list/<account>/<org>/`, one folder
// pair per signed-in account (checked against config.json's lastKnownAccountUuid and
// lastActiveOrgUuid: the first level is the account), and the active one from the two ids its config.json remembers.
// That format is undocumented: everything here degrades to "no accounts" instead of failing, and
// nothing but those two ids is ever read from config.json (it also holds sign-in state). An
// account is the (org, id) pair; the owner names it (personal, org), and the name is stored in
// the workspace, never in the kernel. No e-mail, no token is read or kept.
export type ClaudeAccountRef = { org: string; id: string };

export type ClaudeAccount = ClaudeAccountRef & {
  label?: string;
  active: boolean;
};

export type ClaudeAccounts = {
  accounts: ClaudeAccount[];
  // The account Desktop was last signed in to, when it is among the folders found.
  active?: ClaudeAccount;
};

function desktopDir(
  home: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform === "darwin")
    return path.join(home, "Library", "Application Support", "Claude");
  if (platform === "win32")
    return path.join(
      process.env.APPDATA ?? path.join(home, "AppData", "Roaming"),
      "Claude",
    );
  return undefined;
}

function subdirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

// Only these two keys are taken from Desktop's config.json.
function lastActive(dir: string): Partial<ClaudeAccountRef> {
  try {
    const config = JSON.parse(
      readFileSync(path.join(dir, "config.json"), "utf8"),
    ) as { lastKnownAccountUuid?: unknown; lastActiveOrgUuid?: unknown };
    return {
      ...(typeof config.lastActiveOrgUuid === "string"
        ? { org: config.lastActiveOrgUuid }
        : {}),
      ...(typeof config.lastKnownAccountUuid === "string"
        ? { id: config.lastKnownAccountUuid }
        : {}),
    };
  } catch {
    return {};
  }
}

function claudeAccountsFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "clients", "claude-accounts.json");
}

const accountKey = (account: ClaudeAccountRef): string =>
  `${account.org}/${account.id}`;

export async function readAccountLabels(): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(claudeAccountsFile(), "utf8")) as {
      labels?: unknown;
    };
    const labels: Record<string, string> = {};
    if (parsed.labels && typeof parsed.labels === "object")
      for (const [key, value] of Object.entries(parsed.labels))
        if (typeof value === "string" && value.trim())
          labels[key] = value.trim();
    return labels;
  } catch {
    return {};
  }
}

export function detectClaudeAccounts(
  labels: Record<string, string> = {},
  home: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): ClaudeAccounts {
  const dir = desktopDir(home, platform);
  if (!dir) return { accounts: [] };
  const last = lastActive(dir);
  const root = path.join(dir, "plugin-list");
  const accounts: ClaudeAccount[] = [];
  for (const id of subdirs(root))
    for (const org of subdirs(path.join(root, id))) {
      const label = labels[accountKey({ org, id })];
      accounts.push({
        org,
        id,
        ...(label ? { label } : {}),
        active: org === last.org && id === last.id,
      });
    }
  return { accounts, active: accounts.find((account) => account.active) };
}

export async function claudeAccounts(
  home?: string,
  platform?: NodeJS.Platform,
): Promise<ClaudeAccounts> {
  return detectClaudeAccounts(await readAccountLabels(), home, platform);
}

const MAX_ACCOUNT_LABEL_BYTES = 40;

// A label is one short word or phrase; "personal", "org".
function validAccountLabel(label: string): boolean {
  const trimmed = label.trim();
  return (
    trimmed.length > 0 &&
    Buffer.byteLength(trimmed, "utf8") <= MAX_ACCOUNT_LABEL_BYTES &&
    !/[\p{Cc}\u2028\u2029]/u.test(trimmed)
  );
}

// The account a user names by label or by the start of its account id (at least 4 characters).
// An id shared by two orgs, or a label two accounts share, is ambiguous and matches none.
export function matchAccount(
  accounts: ClaudeAccount[],
  ref: string,
): ClaudeAccount | undefined {
  const wanted = ref.trim().toLowerCase();
  if (!wanted) return undefined;
  const byLabel = accounts.filter(
    (account) => account.label?.toLowerCase() === wanted,
  );
  if (byLabel.length === 1) return byLabel[0];
  if (byLabel.length > 1 || wanted.length < 4) return undefined;
  const byId = accounts.filter((account) =>
    account.id.toLowerCase().startsWith(wanted),
  );
  return byId.length === 1 ? byId[0] : undefined;
}

export async function setAccountLabel(
  account: ClaudeAccountRef,
  label: string,
): Promise<void> {
  if (!validAccountLabel(label))
    throw new Error(
      `a label is one line of at most ${MAX_ACCOUNT_LABEL_BYTES} bytes`,
    );
  const labels = await readAccountLabels();
  labels[accountKey(account)] = label.trim();
  const file = claudeAccountsFile();
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWrite(file, `${JSON.stringify({ labels }, null, 2)}\n`);
}
