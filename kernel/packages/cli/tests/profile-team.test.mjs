import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { profileSkills } from "@ocean/connect/skills/skill-hub.js";
import { resolveProfile } from "@ocean/core/domain/profiles/profile-resolution.js";
import {
  LEAD_BODY_MAX_BYTES,
  leadProfileBody,
  profileCatalog,
} from "@ocean/core/profiles/session-profile.js";
import { SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { readToolSelection } from "@ocean/core/shared/tool-groups.js";
import { callOceanToolAs } from "@ocean/services/integrations/mcp/ocean-server.js";
import { askProfile, parseConsult } from "@ocean/work/runs/ask-profile.js";
import { oceanContext } from "@ocean/work/sessions/hooks/session-start-hook.js";
import { createAgentRuntime } from "../dist/composition/runtime.js";
import { loadSkillIndex } from "../dist/infrastructure/filesystem/skill-loader.js";

async function workspace(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), "profile-team-"));
  await mkdir(path.join(root, SYSTEM_DIR), { recursive: true });
  await cp(
    new URL("../templates/profiles-v3/", import.meta.url),
    path.join(root, SYSTEM_DIR, "profiles"),
    { recursive: true },
  );
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  try {
    await fn(root);
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}

// A provider that plays the given replies in order and keeps each request it got.
function provider(replies) {
  const requests = [];
  return {
    requests,
    runtime: createAgentRuntime({
      loadSkillIndex: async () => [],
      executeProvider: async (request) => {
        requests.push(request);
        const reply = replies.shift();
        if (reply === undefined)
          return { exitCode: 1, events: [], stderr: "no reply" };
        request.onEvent({
          type: "json",
          data: { type: "result", result: reply },
        });
        return { exitCode: 0, events: [], stderr: "" };
      },
    }),
  };
}

test("the lead is the default, never displaces a match, and base stands in without it", () => {
  const profiles = [
    { name: "base" },
    { name: "ceo" },
    { name: "frontend", signals: ["dep:react"] },
  ];
  assert.equal(resolveProfile({ profiles }).primary, "ceo");
  assert.equal(
    resolveProfile({ profiles, signals: ["dep:react"] }).primary,
    "frontend",
  );
  assert.equal(
    resolveProfile({ profiles, projectProfiles: ["base"] }).primary,
    "base",
  );
  assert.equal(
    resolveProfile({ profiles: profiles.filter((p) => p.name !== "ceo") })
      .primary,
    "base",
  );
});

test("every session gets the lead's whole body", async () => {
  await workspace(async () => {
    const lead = leadProfileBody(await profileCatalog());
    assert.ok(Buffer.byteLength(lead) <= LEAD_BODY_MAX_BYTES);
    assert.ok(!lead.endsWith("…"), "the shipped body fits uncut");
    assert.ok((await oceanContext(os.tmpdir())).includes(lead));
  });
});

test("a writable profile answers read-only, in one run", async () => {
  await workspace(async (root) => {
    const { requests, runtime } = provider(["Use logical classes."]);
    const answer = await askProfile(
      { profile: "frontend", question: "RTL?", cwd: root },
      runtime,
    );
    assert.equal(answer.answer, "Use logical classes.");
    assert.equal(answer.consulted, undefined);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].readOnly, true);
    assert.equal(requests[0].writeScope, undefined);
    assert.equal(requests[0].lean, true);
  });
});

test("an asked profile consults one other, gets the reply, and cannot go on", async () => {
  await workspace(async (root) => {
    const { requests, runtime } = provider([
      "ASK security: Is the token safe there?",
      "No, use a cookie.",
      "ASK backend: and now?",
    ]);
    const answer = await askProfile(
      { profile: "frontend", question: "Where do I keep it?", cwd: root },
      runtime,
    );
    assert.equal(answer.consulted, "security");
    assert.equal(requests.length, 3);
    assert.match(requests[1].prompt, /Is the token safe there\?/);
    assert.match(requests[2].prompt, /No, use a cookie\./);
    assert.match(requests[2].prompt, /Where do I keep it\?/);
  });
});

test("an unknown profile, an empty question and a failed run are errors", async () => {
  await workspace(async (root) => {
    const { requests, runtime } = provider([]);
    const ask = (profile, question) =>
      askProfile({ profile, question, cwd: root }, runtime);
    await assert.rejects(ask("nobody", "hi"), /no profile named nobody/);
    await assert.rejects(ask("frontend", "  "), /empty/);
    assert.equal(requests.length, 0);
    await assert.rejects(ask("frontend", "hi"), /did not answer/);
  });
});

test("only a reply that is an ASK line for an installed profile consults", () => {
  const team = ["security"];
  assert.deepEqual(parseConsult("ASK security: ok?\n", team), {
    profile: "security",
    question: "ok?",
  });
  assert.equal(parseConsult("I would say:\nASK security: ok?", team), null);
  assert.equal(parseConsult("ASK nobody: ok?", team), null);
});

test("ocean_profile_add merges profiles into the folder's selection", async () => {
  await workspace(async (root) => {
    const cwd = path.join(root, "empty");
    await mkdir(cwd);
    const call = (names) =>
      callOceanToolAs("test", "ocean_profile_add", { names, cwd }, {});
    const text = await call(["frontend", "security"]);
    assert.match(text, /^Added to ceo: frontend, security\./);
    assert.match(text, /# Profile frontend/);
    assert.match(text, /# Profile security/);
    const selection = await readToolSelection(cwd);
    assert.equal(selection.primary, "ceo");
    assert.deepEqual(selection.secondary, ["frontend", "security"]);
    await assert.rejects(call(["nobody"]), /no profile named nobody/);
    await assert.rejects(call([]), /one to three/);
  });
});

test("ocean_profile_ask is refused where no agent can be started", async () => {
  await assert.rejects(
    callOceanToolAs(
      "test",
      "ocean_profile_ask",
      { profile: "ceo", question: "hi" },
      {},
    ),
    /cannot start another profile/,
  );
});

test("a missing skill is found in Claude's synced folder and installed once", async () => {
  await workspace(async (root) => {
    const home = path.join(root, "home");
    const source = path.join(home, ".claude", "skills", "synced", "me", "pdf");
    await mkdir(source, { recursive: true });
    await writeFile(
      path.join(source, "SKILL.md"),
      "---\nname: pdf\ndescription: PDFs\n---\n",
    );
    const of = (report, skill) => report.find((entry) => entry.skill === skill);

    const before = await profileSkills({ home });
    assert.equal(of(before, "pdf").status, "available");
    assert.deepEqual(of(before, "pdf").profiles, ["docs-office"]);
    assert.equal(of(before, "docx").status, "not found");
    assert.equal(of(before, "verification"), undefined);
    await assert.rejects(loadSkillIndex(["pdf"]), /Skill not found: pdf/);

    const done = await profileSkills({ home, install: true });
    assert.equal(of(done, "pdf").status, "installed");
    assert.equal((await loadSkillIndex(["pdf"]))[0].description, "PDFs");
    assert.match(
      await readFile(
        path.join(root, SYSTEM_DIR, "skills", "pdf", "SKILL.md"),
        "utf8",
      ),
      /name: pdf/,
    );
    assert.equal(of(await profileSkills({ home }), "pdf"), undefined);
  });
});
