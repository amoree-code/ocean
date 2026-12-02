import assert from "node:assert/strict";
import test from "node:test";
import { resolveProfile } from "@ocean/core/domain/profiles/profile-resolution.js";
import { profileDoctor } from "../dist/application/profiles/profile-doctor.js";

// T-344 3a: a session that nothing else routes takes the profile its message calls for; a
// week of unrouted sessions is a finding.

const PROFILES = [
  { name: "base" },
  { name: "qa-testing", triggers: ["flaky test", "coverage", "regression"] },
  { name: "frontend", triggers: ["react component"], signals: ["dep:react"] },
];

test("prompt routes a session only when project, task and signals give nothing", () => {
  const byPrompt = resolveProfile({
    profiles: PROFILES,
    prompt: "this flaky test needs coverage",
  });
  assert.equal(byPrompt.primary, "qa-testing");
  assert.equal(byPrompt.confidence, "low");
  assert.match(byPrompt.why.join(" "), /prompt matches qa-testing/);

  const byProject = resolveProfile({
    profiles: PROFILES,
    projectProfiles: ["frontend"],
    prompt: "this flaky test needs coverage",
  });
  assert.equal(byProject.primary, "frontend");
  assert.deepEqual(byProject.secondary, ["qa-testing"]);
});

test("a loose prompt word stays on base, and so does no prompt", () => {
  const loose = resolveProfile({ profiles: PROFILES, prompt: "coverage?" });
  assert.equal(loose.primary, "base");
  assert.equal(loose.confidence, "none");
  assert.equal(resolveProfile({ profiles: PROFILES }).primary, "base");
});

test("task text routes before the prompt does", () => {
  const result = resolveProfile({
    profiles: PROFILES,
    task: { id: "T-1", title: "react component for the header" },
    prompt: "this flaky test needs coverage",
  });
  assert.equal(result.primary, "frontend");
  assert.equal(result.confidence, "medium");
});

test("doctor flags a week where over half the sessions matched nothing, and counts reroutes", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const line = (fields) =>
    JSON.stringify({ ts: "2026-11-30T10:00:00Z", source: "hook", ...fields });
  const log = [
    ...Array.from({ length: 4 }, () =>
      line({ project: "a", profile: "base", confidence: "none" }),
    ),
    ...Array.from({ length: 2 }, () =>
      line({ project: "b", profile: "frontend", confidence: "high" }),
    ),
    line({
      source: "prompt",
      project: "a",
      profile: "qa-testing",
      confidence: "low",
    }),
  ].join("\n");
  const report = profileDoctor(log, ["base", "frontend", "qa-testing"], {
    now,
  });
  assert.equal(report.sessions, 6);
  assert.equal(report.rerouted, 1);
  const finding = report.findings.find((f) => f.kind === "mostly-unrouted");
  assert.ok(finding);
  assert.equal(finding.count, 4);

  const healthy = profileDoctor(
    [
      ...Array.from({ length: 5 }, () =>
        line({ project: "b", profile: "frontend", confidence: "high" }),
      ),
      line({ project: "a", profile: "base", confidence: "none" }),
    ].join("\n"),
    [],
    { now },
  );
  assert.equal(
    healthy.findings.some((f) => f.kind === "mostly-unrouted"),
    false,
  );
});
