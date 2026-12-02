import {
  type ActionInput,
  buildActionRecord,
  type DecideOptions,
  decide,
  type QueueReason,
} from "../decision/decision.js";
import type { Workflow, WorkflowStep } from "./workflow.js";

// T-346 increment 2: what a workflow would do, decided but not done. This is a pure function:
// it builds each step's action record and asks the Phase 4 decision check, and touches no
// store, file, process or provider. `ocean workflows test` prints it.
//
//   auto     the step would run on its own
//   queue    it would wait for the owner (the reasons say why)
//   approval an approval step: it always waits, that is what it is for
//
// An agent step is one `provider.invoke` here; the writes the agent makes while it runs are
// routed one by one at run time, each through the same check.

type StepPlan = {
  id: string;
  kind: WorkflowStep["kind"];
  summary: string;
  route: "auto" | "queue" | "approval";
  reasons: QueueReason[];
};

export type WorkflowPlan = {
  id: string;
  trigger: string;
  profile: string;
  enabled: boolean;
  // true when the global pause switch or a spend cap would queue everything.
  paused: boolean;
  steps: StepPlan[];
  // The step the run would stop at first, or null when every step would run on its own.
  waitsAt: string | null;
};

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function actionFor(
  workflow: Workflow,
  step: WorkflowStep,
): { input: ActionInput; summary: string } | null {
  const common = {
    profile:
      step.kind === "agent" && step.profile ? step.profile : workflow.profile,
    confidence: step.confidence,
    money: step.money,
    newRecipient: step.newRecipient,
  };
  switch (step.kind) {
    case "agent":
      return {
        summary: `run the agent: ${oneLine(step.prompt)}`,
        input: {
          ...common,
          op: "provider.invoke",
          target: `workflow:${workflow.id}/${step.id}`,
        },
      };
    case "command":
      return {
        summary: `run: ${oneLine(step.run)}`,
        input: {
          ...common,
          op: "execute.command",
          target: step.run,
          reversible: step.reversible,
        },
      };
    case "notify":
      return {
        summary: `tell ${step.to}: ${oneLine(step.message)}`,
        input: {
          ...common,
          op: "provider.invoke",
          target: `notify:${step.to}`,
          // Telling the owner's own inbox reaches no one new; anyone else does.
          newRecipient: step.newRecipient || step.to !== "inbox",
        },
      };
    case "approval":
      return null;
  }
}

export function planWorkflow(
  workflow: Workflow,
  options: DecideOptions = {},
): WorkflowPlan {
  const steps: StepPlan[] = workflow.steps.map((step) => {
    const action = actionFor(workflow, step);
    if (!action)
      return {
        id: step.id,
        kind: step.kind,
        summary: `ask you: ${oneLine(step.kind === "approval" ? step.ask : "")}`,
        route: "approval",
        reasons: [],
      };
    const decision = decide(buildActionRecord(action.input), options);
    return {
      id: step.id,
      kind: step.kind,
      summary: action.summary,
      route: decision.route,
      reasons: decision.reasons,
    };
  });
  return {
    id: workflow.id,
    trigger:
      workflow.trigger.kind === "interval"
        ? workflow.trigger.text
        : workflow.trigger.kind,
    profile: workflow.profile,
    enabled: workflow.enabled,
    paused: options.paused === true,
    steps,
    waitsAt: steps.find((step) => step.route !== "auto")?.id ?? null,
  };
}
