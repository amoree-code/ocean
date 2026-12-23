const commandGroups = [
  [
    "Workspace",
    "setup, uninstall, doctor, policy, context, project, tasks, sessions",
  ],
  ["Execution", "run, profiles, schedule, workflows, service, cost"],
  ["Providers", "clients, connectors, adopt, mcp, skills, browser"],
  ["Knowledge", "memory, capture, day, health, obsidian"],
  [
    "Internal",
    "hook, migrate, intercept, layout (clients, shims and migrations call these)",
  ],
] as const;

export function renderHelp(): string {
  const groups = commandGroups
    .map(([label, commands]) => `  ${label.padEnd(12)} ${commands}`)
    .join("\n");
  return `Usage: ocean <command> [options]\n\nCommands:\n${groups}\n\nGlobal options:\n  -h, --help     Show this help\n  -v, --version  Show the installed version\n\nRun \`ocean <command> --help\` for one command's usage. Older command names still work and say what they became.`;
}

// One entry per command in commandRegistry (a test keeps the two in step): what it does, and
// its usage line as the command itself prints it on a bad argument.
export const commandHelp: Record<string, [summary: string, usage: string]> = {
  setup: [
    "Create the private workspace, the AI CLI shims, the shell profile entry and the login service; onboard runs the pending first-run steps, path prints the PATH line.",
    "ocean setup [--obsidian <vault-path>] [--read-write] | onboard [--yes] [--status] [--reset <step>] | path",
  ],
  uninstall: [
    "Undo setup and clients apply outside the workspace; shows the plan until --yes, --purge also deletes the workspace.",
    "ocean uninstall [--yes] [--purge] [--json]",
  ],
  doctor: [
    "Check the workspace, clients and integrations; exits 1 on any FAIL. An area narrows it; repair shows what doctor can fix and --fix applies it.",
    "ocean doctor [--json] | tasks|sessions|profiles|connectors|clients|memory|project|skills [args] | repair [--fix]",
  ],
  policy: [
    "List the charter's policies, check them, print one, or decide whether work should checkpoint now.",
    "ocean policy [list|doctor|<name>] | checkpoint [--task <id>] [--verification <result>] [--complete] [--json]",
  ],
  context: [
    "Print the workspace context for the current folder, or each client's always-on context cost.",
    "ocean context [--json] | cost [--json] [--budget <bytes>] [--project <dir>]",
  ],
  project: [
    "Resolve, bind, register, rename, index projects, and show each one's live status.",
    "ocean project resolve [path]|bind <name> <path> [--add]|register [path]|unbind <path>|rename <id> <new-id>|list|status [--json] [--write]|migrate [--write]|index [--write]",
  ],
  tasks: [
    "List, create, claim, checkpoint, verify and complete tasks; loop runs repeated agent runs on one task.",
    "ocean tasks list [state] [--project <id>] [--pretty]|new <title> [--project <id>]|doctor [--all]|index [--write]|checkpoint <id> --note <text> [--next <text>]|verify <id>|complete <id>|sync [--all] [--dry-run]|claim <id> --by <name> [--paths a,b] [--force]|release <id> [--by <name>] [--force]|archive [--apply|--auto]|renumber --project <id> --prefix <PREFIX> [--write]|loop start <task-id> <profile> --approve --verify <cmd> --max-runs N --budget-tokens N --no-progress N --escalate inbox [--interval-ms N] [--max-attempts N] --prompt <text>|loop status|loop stop <loop-id>|loop worker-once|loop worker",
  ],
  sessions: [
    "List, show, resume, promote and compact recorded sessions; create and show handoffs; relink; what session capture's extraction calls cost.",
    "ocean sessions list|show <session-id>|summary <session-id>|events <session-id>|resume <session-id> <prompt>|promote <session-id> [knowledge/<kind>] --approve|doctor [hours] [--apply]|compact [--keep-days N] [--simulate]|compact --apply --before <iso> --plan <fingerprint>|handoff create [--task <id>] [--session <id>] [--next <action>]|handoff show <id>|handoff context <id>|handoff list [--task <id>] [--project <id>]|cost [--days N] [--weeks N] [--json]",
  ],
  run: [
    "Run a headless agent with a profile and record the session; --op classifies a plain-language request and runs the matching Ocean operation (--dry only classifies).",
    "ocean run --profile <name> [--client <client>] [--task <id>] [--handoff <id>] --prompt <text> | --op [--dry] <text>",
  ],
  profiles: [
    "Validate, upgrade or suggest agent profiles.",
    "ocean profiles validate | upgrade --check | --apply | --rollback | migrate --check | --apply | --rollback | suggest --task <id> [--profile <name>]",
  ],
  schedule: [
    "Add, list and run scheduled agent runs.",
    "ocean schedule list|add <id> <profile> <interval-ms> --verify <cmd> --max-runs N --budget-tokens N --no-progress N --escalate inbox <prompt>|enable|disable|run-due|run-now|worker-once|worker",
  ],
  workflows: [
    "List workflow files; test is a dry run that executes nothing; run executes one, each step through the decision check; approve continues a run that stopped for you; fire starts the workflows listening for an event; cancel stops a run; retry starts a failed or cancelled run again; enable and disable set the enabled flag in the file; templates lists the starter workflows and install copies one into bridge/workflows, switched off; create reads a drafted workflow file from stdin, checks it, shows the preview and saves it (switched off) only with --yes.",
    "ocean workflows list | test <id> | run <id> | approve <id> <run-id> | retry <id> <run-id> | fire <event> [json] | cancel <run-id> | enable <id> | disable <id> | templates | install <template> [id] | create <id> [--yes]",
  ],
  service: [
    "Run the background service in the foreground (setup's login entry starts it); webhook serves the local gateway on 127.0.0.1.",
    "ocean service | webhook (needs OCEAN_GATEWAY_TOKEN)",
  ],
  cost: [
    "What Claude use cost over the last N days at API list price, from local transcripts, the extraction log and the Desktop plan meter, with anomalies flagged.",
    "ocean cost [--days N] [--by day|hour|client|project|model|session|kind] [--json]",
  ],
  clients: [
    "Connect installed AI clients to Ocean's MCP server and hooks, install and update their CLIs, inspect and open them, and sign in; apply shows the plan until --yes.",
    "ocean clients status [--json] [--days <n>] | detect|plan [--json] | apply [--client <id>…] [--yes] | verify [<id>…] | confirm <id>… --label in-app|headless|connected|blocked [--via <evidence>] [--reason <why>] | gateway [<id> on|off] [--default gateway|per-server] | allow|deny|unset <id> <server> | ledger | repair | restore [--batch <id>] | list|test [provider] [--json] | open <provider> [provider-args] [-- provider-args] | wrappers [provider] [--json] | vscode-wrapper [--settings <path>] [--apply] | sync | register <id> [command] | enable <id> | disable <id> | manage | doctor [absolute-provider-path] | install <client> [--yes] | update <client> --yes | remove <client> --yes | catalog | auth status|login <client>",
  ],
  connectors: [
    "List, check and add connector entries (pinned, token-free; adding needs --approve), manage marketplace packages (permissions need --yes), and search for servers a profile could use.",
    "ocean connectors list [--profile <name>] [--json]|doctor|add <entry.json> --approve|remove <id>|auth <id>|scout <profile>|market list|install <name> [--version <v>]|update <name>|uninstall <name>|search <term>|add <server.json|registry name>|secret list|set|remove <name> [<value name>] [--index <file>]... [--yes] [--accept-flagged]",
  ],
  adopt: [
    "Bring an open-source GitHub repository in: a shallow clone into bridge/adopted/ pinned to a commit (nothing in it is installed or run), the slot it fits (skill, mcp, computer, stt, tts, vad or reference) and a knowledge note in 05-knowledge/repos/. --dry-run clones to a temporary folder and writes nothing. `adopt register <owner__repo> --profile <name>[,<name>] [--skill <folder>] [--kind skill|mcp]` turns the copy into a marketplace capability: it is scanned, then queued for your approval; run the same command again after approving to install it and list it in those profiles. An adopted capability loads only in a profile that lists it. A speech repository (tts, or stt with `--protocol openai|whisper`) takes no profile: start its server yourself, then `adopt register <owner__repo> --url http://127.0.0.1:<port> --protocol openai|piper --lang <ar|en|ar,en> [--voice <name>]` (a Piper voice speaks one language), and pick the voice in Settings > Voice. A computer-control repository (--kind computer) has no registry server.json, so it needs `--server-json <file>`, a launch spec you wrote or read; it is hidden from every client until allowed by name. `adopt update <owner__repo>` fetches the newest commit, shows which files changed (names and sizes, never the text) and asks for approval of the new content while the installed version keeps running; `adopt remove <owner__repo> [--skill <folder> | --all] [--delete-copy]` uninstalls it and takes it out of every profile, keeping the copy and note unless --delete-copy.",
    "ocean adopt <github-url> [--dry-run] [--json]\n  ocean adopt register <owner__repo> --profile <name>[,<name>] [--skill <folder>] [--kind skill|mcp|computer] [--server-json <file>] [--json]\n  ocean adopt register <owner__repo> --url <local http address> --protocol openai|piper|whisper --lang <ar|en|ar,en> [--kind tts|stt] [--voice <name>] [--model <name>] [--json]\n  ocean adopt update <owner__repo> [--json]\n  ocean adopt remove <owner__repo> [--skill <folder> | --all] [--delete-copy] [--json]",
  ],
  mcp: [
    "Print MCP client configs, or serve Ocean's MCP server, its remote (phone) endpoint and the gateway.",
    "ocean mcp config|playwright-config|gateway-config|serve|remote status|on|off [--revoke-all]|token create|list|revoke|serve|gateway|status [--check] [--json]|probe-client [report] [--log <file>]|browser-service uninstall",
  ],
  skills: [
    "Sync, list, add, review and learn skills.",
    "ocean skills sync|doctor|list [status|id]|observe [session-id]|add <id> <name> <instructions>|review <id> promoted|rejected|learn <session-id>|migrate",
  ],
  browser: [
    "Drive a browser session; uploads and submits need --approve.",
    "ocean browser use|attach|profile|block|usage|status|stop|detect|open|show|events|close|approve|navigate|read|observe|extract|click|type|replace-text|select|scroll|wait|upload|download|submit|run",
  ],
  memory: [
    "Search, read, review and maintain memory records and the brain index.",
    "ocean memory doctor|sync [--apply]|review [list|approve <id> [--to <path>]|reject <id>]|eval <questions.json|.jsonl> [--k N] [--min R] [--fts]|hygiene [--yes]|drift [--yes]|digest|harvest [--source <id>] [--yes]|import-claude <export-dir> [--yes]|history [path] [--limit N]|audit [--client <name>] [--days N] [--limit N] [--json]|restore <id> [--hash <sha256>]|delete <path> --hash <sha256>|purge [--days N] [--yes]|facts <profile> [key] [value]|facts <profile> delete <key>|reindex [--no-vectors]|search <q> [--project <id>|--all] [--type T] [--since D] [--as-of D] [--fts] [--json]|read <id|path>|neighbors <id|path> [--depth N] [--project <id>|--all]",
  ],
  capture: [
    "Put things into Ocean: a note, an idea (save, classify, discard), a command's recorded output, what AI clients hold (import; a dry run until --yes), or Claude Desktop's chats.",
    'ocean capture note "<text>" | idea save <title> <content> [--session <id>]|list [status]|classify <id> <target>|discard <id> | observe -- <command> [args]|show <id> [--grep <pattern>] | import [--yes] [--daily]|search [words…] [--project <id>] [--client <id>] [--limit N] [--json]|report | desktop capture [--dry-run] [--export <folder>] [--since <date>] [--quiet <minutes>] [--json] | add <idea>|scan [session-id]|list [status]|promote <id> <target>|discard <id>',
  ],
  day: [
    "The day's notes: start writes the morning half of today's note, end harvests the day's sessions, week and month distill, brief and interests feed it, express drafts a CV/LinkedIn/scholarship text, auto runs the whole rhythm once per period.",
    "ocean day start [--apply] [--news <bounded-news-summary>] | end [--date YYYY-MM-DD | --pending] [--yes]|archive [--days N] [--yes]|undo <YYYY-MM-DD> | week [--date YYYY-MM-DD] [--yes] | month [--month-of YYYY-MM] [--yes] | brief [--weekly] [--dry-run] [--date YYYY-MM-DD] | interests discover [--yes]|signals [--weeks N] [--yes]|decay [--weeks N] [--yes]|keep <name>|skip <name> | express cv|linkedin|scholarship [--dry-run] | auto [--yes]",
  ],
  health: [
    "Ocean's health numbers from real data (default: scorecard), recurring errors and failure records, the lesson and skill curator, and the nightly jobs.",
    "ocean health [scorecard] [--json] [--write] | failures [list] [--json]|open <id> <signature> --title <t> --mechanism <why> [--lesson <id>] [--rung <r>]|status <id> <status> [--by <mechanism>]|climb <id> | telemetry [--days N] [--yes] | curator [--yes]|review <lesson:id|skill:name> | nightly [--yes] [--if-due]",
  ],
  obsidian: [
    "Connect, sync and write to an Obsidian vault (read-only unless --read-write).",
    "ocean obsidian connect <vault-path> [--read-write]|discover|sync|templates [--yes]|watch|inbox|write|conflicts resolve <id> --keep=vault|ocean",
  ],
  hook: [
    "Session hooks the AI clients call; session-end reads its payload from stdin.",
    "ocean hook session-start [--client <client>] [--repair] | session-end [--client <client>]",
  ],
  migrate: [
    "Migrate the session store; a dry run until --apply.",
    "ocean migrate [--apply]",
  ],
  intercept: [
    "Run an AI CLI through Ocean's session capture (the shims call this).",
    "ocean intercept --client <provider> -- [args]",
  ],
  layout: [
    "Deprecated (removed next major): plan, apply or roll back the workspace layout move.",
    "ocean layout plan | apply --yes | rollback --yes",
  ],
};

const HELP_FLAGS = new Set(["--help", "-h"]);

// A help flag anywhere before `--` is Ocean's, for every command: `client sync --help` once ran the
// sync. Arguments after `--` belong to the wrapped program or the free text, so
// `ocean client open claude -- --help` reaches Claude.
export function wantsCommandHelp(args: string[]): boolean {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((arg) =>
    HELP_FLAGS.has(arg),
  );
}

export function renderCommandHelp(command: string): string {
  const [summary, usage] = commandHelp[command] ?? [
    "",
    `ocean ${command} [options]`,
  ];
  return `Usage: ${usage}\n\n${summary}`.trimEnd();
}
