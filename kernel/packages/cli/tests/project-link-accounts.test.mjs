import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  detectClaudeAccounts,
  matchAccount,
  readAccountLabels,
  setAccountLabel,
} from "@ocean/core/shared/claude-accounts.js";
import { claudeProjectsFile } from "@ocean/core/shared/project-legacy.js";
import {
  projectLinkRecords,
  readProjectManifest,
  upsertProjectLink,
} from "@ocean/core/shared/project-manifest.js";
import {
  confirmSeenClaudeLinks,
  linkProjectAlias,
  relinkClaudeProjects,
} from "@ocean/core/shared/project-register.js";
import {
  formatProjectLinks,
  projectLinks,
} from "@ocean/services/projects/project-links.js";

// T-367 P2: link records carry the Claude account they were made on; old aliases still read.

const ORG_A = "11111111-aaaa-4aaa-8aaa-000000000001";
const ORG_B = "22222222-bbbb-4bbb-8bbb-000000000002";
const ACC_ONE = "aaaaaaaa-1111-4111-8111-000000000001";
const ACC_TWO = "bbbbbbbb-2222-4222-8222-000000000002";

async function inWorkspace(run) {
  const previous = process.env.OCEAN_ROOT;
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-accounts-"));
  process.env.OCEAN_ROOT = root;
  try {
    await run(root);
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

async function project(root, dir, fields) {
  await mkdir(path.join(root, dir), { recursive: true });
  await writeFile(
    path.join(root, dir, "project.json"),
    `${JSON.stringify({ paths: [], created: "2026-12-18T00:00:00.000Z", autoRegistered: false, ...fields })}\n`,
  );
}

// A fake Claude Desktop folder: two accounts, the second one last active.
async function fakeDesktop() {
  const home = await mkdtemp(path.join(os.tmpdir(), "ocean-desktop-"));
  const dir = path.join(home, "Library", "Application Support", "Claude");
  await mkdir(path.join(dir, "plugin-list", ACC_ONE, ORG_A), {
    recursive: true,
  });
  await mkdir(path.join(dir, "plugin-list", ACC_TWO, ORG_B), {
    recursive: true,
  });
  await writeFile(
    path.join(dir, "config.json"),
    JSON.stringify({
      lastActiveOrgUuid: ORG_B,
      lastKnownAccountUuid: ACC_TWO,
      "oauth:tokenCache": "never-read",
    }),
  );
  return home;
}

test("accounts come from Desktop's folders, the active one from its config, labels from the workspace", async () => {
  await inWorkspace(async () => {
    const home = await fakeDesktop();
    const bare = detectClaudeAccounts({}, home, "darwin");
    assert.equal(bare.accounts.length, 2);
    assert.equal(bare.active?.id, ACC_TWO);
    assert.equal(bare.active?.label, undefined);

    await setAccountLabel({ org: ORG_B, id: ACC_TWO }, " org ");
    assert.deepEqual(await readAccountLabels(), {
      [`${ORG_B}/${ACC_TWO}`]: "org",
    });
    const named = detectClaudeAccounts(
      await readAccountLabels(),
      home,
      "darwin",
    );
    assert.equal(named.active?.label, "org");
    assert.equal(matchAccount(named.accounts, "ORG")?.id, ACC_TWO);
    assert.equal(matchAccount(named.accounts, "aaaa")?.id, ACC_ONE);
    assert.equal(matchAccount(named.accounts, "aa"), undefined);
    await assert.rejects(
      setAccountLabel({ org: ORG_B, id: ACC_TWO }, "two\nlines"),
    );
  });
});

test("no Desktop folder, an unknown platform or a broken config read as no accounts", async () => {
  const empty = await mkdtemp(path.join(os.tmpdir(), "ocean-nodesktop-"));
  assert.deepEqual(detectClaudeAccounts({}, empty, "darwin"), {
    accounts: [],
    active: undefined,
  });
  assert.deepEqual(detectClaudeAccounts({}, empty, "linux"), { accounts: [] });
  const home = await fakeDesktop();
  await writeFile(
    path.join(home, "Library", "Application Support", "Claude", "config.json"),
    "{not json",
  );
  const view = detectClaudeAccounts({}, home, "darwin");
  assert.equal(view.accounts.length, 2);
  assert.equal(view.active, undefined);
});

test("linking records the account; an old alias gains a record; a second link on another account is kept apart", async () => {
  await inWorkspace(async (root) => {
    await project(root, "04-projects/products/shop", {
      id: "shop",
      name: "shop",
      aliases: ["Shop Chat"],
    });
    const personal = { org: ORG_A, id: ACC_ONE, label: "personal" };
    const org = { org: ORG_B, id: ACC_TWO, label: "org" };

    const first = await linkProjectAlias("Shop Chat", "shop", personal);
    assert.equal(first.added, false);
    assert.equal(first.account?.label, "personal");
    await linkProjectAlias("Shop Chat", "shop", org);
    // The same account again updates its record, never adds a second.
    await linkProjectAlias("shop chat", "shop", org);
    await linkProjectAlias("Shop Admin", "shop", org);

    const manifest = await readProjectManifest("shop");
    assert.deepEqual(manifest.aliases, ["Shop Chat", "Shop Admin"]);
    const records = projectLinkRecords(manifest);
    assert.equal(records.length, 3);
    assert.deepEqual(
      records.map((record) => `${record.name}@${record.account?.label}`),
      ["Shop Chat@personal", "Shop Chat@org", "Shop Admin@org"],
    );
    assert.ok(records.every((record) => record.seenAt));
  });
});

test("without a known account nothing is recorded and an old manifest is unchanged", async () => {
  await inWorkspace(async (root) => {
    await project(root, "04-projects/products/shop", {
      id: "shop",
      name: "shop",
      aliases: ["Shop Chat"],
    });
    const none = await linkProjectAlias("Shop Chat", "shop");
    assert.equal(none.added, false);
    const added = await linkProjectAlias("Shop Admin", "shop");
    assert.equal(added.added, true);
    const manifest = await readProjectManifest("shop");
    assert.equal(manifest.links, undefined);
    assert.deepEqual(projectLinkRecords(manifest), []);
  });
});

test("records are read best-effort and upsert keeps unknown fields", () => {
  const records = projectLinkRecords({
    links: [
      null,
      "text",
      { kind: "other", name: "x" },
      { kind: "claude-project" },
      { kind: "claude-project", name: "Good", account: { id: "abc" } },
    ],
  });
  assert.deepEqual(records, [
    { kind: "claude-project", name: "Good", account: { id: "abc" } },
  ]);
  const raw = [
    {
      kind: "claude-project",
      name: "Good",
      account: { id: "abc" },
      unconfirmed: true,
      extra: 1,
    },
  ];
  const next = upsertProjectLink(
    { links: raw },
    {
      kind: "claude-project",
      name: "good",
      account: { id: "abc" },
      seenAt: "2026-12-18T00:00:00.000Z",
    },
  );
  assert.equal(next.length, 1);
  assert.equal(next[0].extra, 1);
  assert.equal(next[0].unconfirmed, undefined);
  assert.equal(next[0].seenAt, "2026-12-18T00:00:00.000Z");
});

test("the link map shows the account, other-account links, and a name gone from the active account's scan", async () => {
  await inWorkspace(async (root) => {
    const personal = { org: ORG_A, id: ACC_ONE, label: "personal" };
    const org = { org: ORG_B, id: ACC_TWO, label: "org", active: true };
    await project(root, "04-projects/products/shop", {
      id: "shop",
      name: "shop",
      aliases: ["Shop Chat", "Old Admin", "legacy-id"],
      links: [
        { kind: "claude-project", name: "Shop Chat", account: org },
        { kind: "claude-project", name: "Old Admin", account: org },
        { kind: "claude-project", name: "Personal Shop", account: personal },
      ],
    });
    const file = claudeProjectsFile();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ names: ["Shop Chat"] }));

    const [row] = await projectLinks("shop", { active: org });
    const byName = Object.fromEntries(
      row.claudeProjects.map((link) => [link.name, link]),
    );
    assert.equal(byName["Shop Chat"].here, true);
    assert.equal(byName["Shop Chat"].account, "org");
    assert.equal(byName["Personal Shop"].here, false);
    assert.deepEqual(row.otherAliases, ["legacy-id"]);
    assert.deepEqual(row.stale, [
      "Claude project not in the last scan: Old Admin",
    ]);
    const text = formatProjectLinks([row]);
    assert.match(text, /Shop Chat {2}\[org\]/);
    assert.match(text, /Personal Shop {2}\[personal, other account\]/);
  });
});

// T-367 P3: copy the links of one account to another, preview first; a scan confirms them.

test("relink previews, then copies unconfirmed links and leaves the old account's alone", async () => {
  await inWorkspace(async (root) => {
    const personal = { org: ORG_A, id: ACC_ONE, label: "personal" };
    const org = { org: ORG_B, id: ACC_TWO, label: "org" };
    await project(root, "04-projects/products/shop", {
      id: "shop",
      name: "shop",
      aliases: ["Shop Chat", "Shop Admin"],
      links: [
        { kind: "claude-project", name: "Shop Chat", account: personal },
        { kind: "claude-project", name: "Shop Admin", account: personal },
        { kind: "claude-project", name: "Shop Admin", account: org },
      ],
    });
    await project(root, "04-projects/products/blog", {
      id: "blog",
      name: "blog",
      aliases: ["Blog", "blog-old-id"],
    });

    const preview = await relinkClaudeProjects({
      from: personal,
      to: org,
      write: false,
    });
    assert.deepEqual(preview, [
      { project: "shop", name: "Shop Chat", from: ACC_ONE },
    ]);
    assert.equal(
      projectLinkRecords(await readProjectManifest("shop")).length,
      3,
    );

    await relinkClaudeProjects({ from: personal, to: org, write: true });
    const records = projectLinkRecords(await readProjectManifest("shop"));
    assert.equal(records.length, 4);
    const copy = records.find(
      (record) =>
        record.name === "Shop Chat" && record.account?.label === "org",
    );
    assert.equal(copy.unconfirmed, true);
    assert.equal(
      records.filter((record) => record.account?.label === "personal").length,
      2,
    );
    // Run again: nothing left to copy.
    assert.deepEqual(
      await relinkClaudeProjects({ from: personal, to: org, write: true }),
      [],
    );

    // Old aliases with no account: only the ones that are known Claude project names.
    const old = await relinkClaudeProjects({
      to: org,
      claudeNames: ["blog"],
      write: true,
    });
    assert.deepEqual(old, [{ project: "blog", name: "Blog" }]);
  });
});

test("a scan on the active account confirms its links and records the names it sees", async () => {
  await inWorkspace(async (root) => {
    const org = { org: ORG_B, id: ACC_TWO, label: "org" };
    await project(root, "04-projects/products/shop", {
      id: "shop",
      name: "shop",
      aliases: ["Shop Chat", "Shop Admin", "legacy-id"],
      links: [
        {
          kind: "claude-project",
          name: "Shop Admin",
          account: org,
          unconfirmed: true,
        },
      ],
    });
    const written = await confirmSeenClaudeLinks(
      ["shop admin", "SHOP CHAT", "Unrelated"],
      org,
    );
    assert.deepEqual(written, ["shop"]);
    const records = projectLinkRecords(await readProjectManifest("shop"));
    assert.deepEqual(
      records.map((record) => `${record.name}:${record.unconfirmed ?? false}`),
      ["Shop Admin:false", "Shop Chat:false"],
    );
    // Seen again the same day: nothing is rewritten.
    assert.deepEqual(
      await confirmSeenClaudeLinks(["Shop Admin", "Shop Chat"], org),
      [],
    );
    // An empty scan never touches a manifest.
    assert.deepEqual(await confirmSeenClaudeLinks([], org), []);
  });
});
