// Command names that were merged into another (T-343): old name → the words it now means. The
// old name keeps working, runs the new command, and on a terminal says what it became.
type Rewrite = string[] | ((args: string[]) => string[]);

export const commandAliases: Record<string, Rewrite> = {
  onboard: ["setup", "onboard"],
  env: ["setup", "path"],
  repair: ["doctor", "repair"],
  lifecycle: ["policy", "checkpoint"],
  loop: ["tasks", "loop"],
  session: ["sessions"],
  handoff: ["sessions", "handoff"],
  operate: ["run", "--op"],
  intent: (args) => [
    "run",
    "--op",
    "--dry",
    ...args.slice(args[0] === "classify" ? 1 : 0),
  ],
  gateway: ["service", "webhook"],
  client: (args) =>
    args[0] === "status"
      ? ["clients", "wrappers", ...args.slice(1)]
      : ["clients", ...args],
  install: ["clients", "install"],
  update: ["clients", "update"],
  remove: ["clients", "remove"],
  catalog: ["clients", "catalog"],
  auth: ["clients", "auth"],
  market: ["connectors", "market"],
  scout: ["connectors", "scout"],
  skill: ["skills"],
  note: ["capture", "note"],
  idea: ["capture", "idea"],
  observe: ["capture", "observe"],
  pull: ["capture", "import"],
  desktop: ["capture", "desktop"],
  daily: ["day"],
  harvest: ["day", "end"],
  distill: (args) =>
    args.includes("--month")
      ? ["day", "month", ...args.filter((arg) => arg !== "--month")]
      : ["day", "week", ...args.filter((arg) => arg !== "--week")],
  brief: ["day", "brief"],
  interests: ["day", "interests"],
  express: ["day", "express"],
  rhythm: ["day", "auto"],
  failures: ["health", "failures"],
  telemetry: ["health", "telemetry"],
  scorecard: ["health", "scorecard"],
  curator: ["health", "curator"],
  upkeep: ["health", "nightly"],
};

// The command line after an old name, rewritten to the new one; null for a name that is not an
// alias. Own keys only, like the registry.
export function resolveAlias(command: string, args: string[]): string[] | null {
  if (!Object.hasOwn(commandAliases, command)) return null;
  const rewrite = commandAliases[command];
  return typeof rewrite === "function" ? rewrite(args) : [...rewrite, ...args];
}
