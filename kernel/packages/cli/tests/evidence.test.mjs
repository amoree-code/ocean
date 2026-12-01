import assert from "node:assert/strict";
import test from "node:test";
import { validateEvidence } from "@ocean/core/domain/evidence/evidence.js";

const record = (result, id = "e1") =>
  validateEvidence({
    evidenceId: id,
    sessionId: "s1",
    type: "test",
    source: "unit-test",
    observedAt: "2026-09-10T00:00:00.000Z",
    result,
    criterion: "criterion",
    payload: "{}",
  });
test("rejects evidence payloads over the bounded limit", () =>
  assert.throws(() =>
    validateEvidence({ ...record("proven"), payload: "x".repeat(64_001) }),
  ));
