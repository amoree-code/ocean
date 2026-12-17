// What each role in the agent cycle may do (docs: agent-cycle-plan.md). The profile a role runs
// as is checked against this before the dispatcher starts anything, so a profile edited to give
// the reviewer a write policy or the developer a shell stops the cycle instead of widening it.
// What each row enforces at run time lives next to it: the worktree guard (no shell, writes only
// inside the worktree), read-only runs (Read/Grep/Glob), the checks sandbox, the approval gate.

export type AgentRole = "developer" | "reviewer" | "chief-of-staff";

export type RoleRule = {
  writePolicy: "workspace" | "none";
  // Entries allowed in `allowedCommands`: the model client's own binary, never a shell or tool.
  commands: readonly string[];
};

const CLIENT_BINARIES = [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "hermes",
  "kilo",
  "kimi",
] as const;

export const ROLE_RULES: Record<AgentRole, RoleRule> = {
  // Writes its worktree only; the guard gives it no shell.
  developer: { writePolicy: "workspace", commands: CLIENT_BINARIES },
  // Judges the diff and the check results; writes nothing.
  reviewer: { writePolicy: "none", commands: CLIENT_BINARIES },
  // Drafts and reports; the dispatcher saves its text.
  "chief-of-staff": { writePolicy: "none", commands: CLIENT_BINARIES },
};

// What is wrong with a profile for a role; empty when it fits.
export function roleProblems(
  role: AgentRole,
  profile: { name: string; writePolicy: string; allowedCommands: string[] },
): string[] {
  const rule = ROLE_RULES[role];
  const problems: string[] = [];
  if (profile.writePolicy !== rule.writePolicy)
    problems.push(
      `${profile.name} has writePolicy ${profile.writePolicy}; a ${role} needs ${rule.writePolicy}`,
    );
  const extra = profile.allowedCommands.filter(
    (command) => !rule.commands.includes(command),
  );
  if (extra.length)
    problems.push(
      `${profile.name} allows commands (${extra.join(", ")}); a ${role} runs none`,
    );
  return problems;
}
