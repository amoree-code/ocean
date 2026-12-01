import assert from "node:assert/strict";
import test from "node:test";
import { defaultSkillNames } from "@ocean/core/domain/skills/default-skills.js";

test("default skill policy stays small and verification-first", () => {
  assert.deepEqual(defaultSkillNames("general assistant"), [
    "design-thinking",
    "business-logic",
    "core-thinking",
    "verification",
    "loop",
    "use-browser",
  ]);
  assert.deepEqual(defaultSkillNames("developer"), [
    "design-thinking",
    "business-logic",
    "core-thinking",
    "verification",
    "loop",
    "use-browser",
  ]);
});
