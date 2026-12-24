import { createHash } from "node:crypto";
import { z } from "zod";
import { defaultSkillNames } from "../skills/default-skills.js";

const cliClients = [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "hermes",
  "kilo",
  "kimi",
] as const;
// Completion clients reached over HTTP at a fixed endpoint (T-245 Phase 4). They return text;
// they never spawn a process or touch the workspace.
const apiClients = ["deepseek", "openrouter"] as const;
const providerSchema = z.enum([...cliClients, ...apiClients]);

export type ApiClient = (typeof apiClients)[number];

export function isApiClient(client: string): client is ApiClient {
  return (apiClients as readonly string[]).includes(client);
}
// A model is passed to a CLI as the argument after its model flag; a leading "-" could be
// read as another flag.
const modelSchema = z
  .string()
  .min(1)
  .refine((model) => !model.startsWith("-"), "A model cannot start with -");

const transportSchema = z.enum(["cli", "openai-compatible-api"]);
export type Transport = z.infer<typeof transportSchema>;

// `transport` and `temperature` stay optional (no default) so a v1 binding parses to exactly
// the object it parsed to before schema v2, and its profile identity is unchanged.
const clientBindingSchema = z.object({
  enabled: z.boolean().default(true),
  transport: transportSchema.optional(),
  model: modelSchema.optional(),
  temperature: z.number().min(0).max(2).optional(),
  // A completion client that may call Ocean's bounded tools (T-245 Phase 6). Off unless set.
  toolLoop: z.boolean().optional(),
  profile: z.string().min(1).optional(),
  home: z.string().min(1).optional(),
  mode: z.string().min(1).optional(),
  capabilities: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
});
const governanceSchema = z.object({
  allowedPaths: z.array(z.string()).optional(),
  allowedCommands: z.array(z.string()).optional(),
  writePolicy: z.enum(["none", "workspace", "allowed-paths"]).optional(),
  approvalRequired: z.boolean().optional(),
  network: z.string().min(1).optional(),
});

// A profile name is also a filename (profiles/<name>.md or .json) and a memory namespace
// (memory/profiles/<name>.json), so it is restricted to characters that can never form a path.
// Lowercase only: on a case-insensitive filesystem "Alpha" and "alpha" would share one file.
const profileNamePattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function assertProfileName(name: string): string {
  // typeof first: RegExp#test coerces, so null would otherwise pass as "null".
  if (typeof name !== "string" || !profileNamePattern.test(name))
    throw new Error("Invalid profile name");
  return name;
}

// The least a night may spend: under this a task's developer and reviewer cannot both finish.
export const MIN_NIGHT_TOKENS = 50_000;
const nightWindowPattern = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

const bundleList = z.array(z.string().min(1)).optional();

const rawProfileSchema = z.object({
  // Absent means 1. Schema v1 stays readable for one release; v2 is what role profiles use and
  // v3 (T-338) adds the domain-bundle fields below.
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  name: z.string().regex(profileNamePattern, "Invalid profile name"),
  description: z.string().default(""),
  version: z.string().min(1).default("1.0.0"),
  provider: providerSchema.optional(),
  model: modelSchema.optional(),
  role: z.string().min(1),
  skills: z.array(z.string()).default([]),
  allowedPaths: z.array(z.string()).default([]),
  allowedCommands: z.array(z.string()).default([]),
  writePolicy: z.enum(["none", "workspace", "allowed-paths"]).default("none"),
  contextSources: z.array(z.string()).default([]),
  clients: z.record(z.string(), clientBindingSchema).default({}),
  defaultClient: providerSchema.optional(),
  governance: governanceSchema.optional(),
  memory: z
    .object({
      enabled: z.boolean().default(true),
      scope: z.string().min(1).default("profile"),
    })
    .default({ enabled: true, scope: "profile" }),
  verification: z
    .object({ commands: z.array(z.string()).default([]) })
    .default({ commands: [] }),
  contextCompression: z.enum(["none", "ocean-bounded"]).default("none"),
  // Tokens one dispatched run of this profile may spend (T-358).
  budgetTokens: z.coerce.number().int().positive().optional(),
  // Night shift (v4 track 2): what this profile may do with nobody watching. Absent means off,
  // and a child never inherits it (profile-loader.ts). Only `dispatch` is acted on so far.
  autonomy: z.enum(["off", "read", "draft", "dispatch"]).optional(),
  // Tokens all of one night's tasks for this profile may spend, developer and reviewer together.
  nightBudget: z.coerce.number().int().min(MIN_NIGHT_TOKENS).optional(),
  // Local clock times a night task may start in, "22:00-06:00"; it may cross midnight.
  nightWindow: z
    .string()
    .regex(nightWindowPattern, 'nightWindow is "HH:MM-HH:MM"')
    .refine((window) => {
      const [start, end] = window.split("-");
      return start !== end;
    }, "nightWindow must not start and end at the same time")
    .optional(),
  instructions: z.string().default(""),
  // v3 (T-338): a profile as a domain bundle. Names only, never launch config or secrets.
  kind: z.enum(["role", "domain"]).optional(),
  // The profile this one inherits from; resolved by the loader before validation.
  extends: z
    .string()
    .regex(profileNamePattern, "Invalid profile name")
    .optional(),
  // Words in a prompt or task that point at this profile.
  triggers: bundleList,
  // Repository signals (dependencies, files) that point at this profile.
  signals: bundleList,
  // Ocean gateway members this profile exposes.
  mcp: bundleList,
  // Account connectors (claude.ai) the profile uses; Ocean names them, never toggles them.
  connectors: bundleList,
  // Composio toolkits the profile uses.
  composio: bundleList,
  // Client plugins the profile recommends; enabling a plugin is global to a client.
  plugins: bundleList,
  // T-339: policies summoned with this profile, and Ocean MCP tool groups listed with it.
  policies: bundleList,
  tools: bundleList,
});

const V3_FIELDS = [
  "kind",
  "triggers",
  "signals",
  "mcp",
  "connectors",
  "composio",
  "plugins",
  "policies",
  "tools",
] as const;

// Schema v2 makes explicit what v1 left to defaults: a default client, a model on every
// enabled client, and a closed memory scope.
function refineV2(
  input: z.infer<typeof rawProfileSchema>,
  context: z.RefinementCtx,
): void {
  const issue = (path: (string | number)[], message: string) =>
    context.addIssue({ code: z.ZodIssueCode.custom, path, message });
  if (!input.defaultClient)
    issue(["defaultClient"], "Schema v2 requires a defaultClient");
  else if (!input.clients[input.defaultClient]?.enabled)
    issue(["defaultClient"], "defaultClient must be an enabled client");
  for (const [client, binding] of Object.entries(input.clients))
    if (binding.enabled && !binding.model)
      issue(["clients", client, "model"], "Schema v2 requires a model");
  if (!["profile", "disabled"].includes(input.memory.scope))
    issue(
      ["memory", "scope"],
      'Schema v2 memory.scope is "profile" or "disabled"',
    );
}

export const profileSchema = rawProfileSchema
  .superRefine((input, context) => {
    if (input.schemaVersion >= 2) refineV2(input, context);
    // A bundle field on v1/v2 would be outside the identity hash, so an edit to it could never
    // be detected; it needs v3.
    if (input.schemaVersion < 3)
      for (const field of V3_FIELDS)
        if (input[field] !== undefined)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} requires schemaVersion 3`,
          });
    // Unattended work is always bounded: no window or no budget is an error, not a default.
    if (input.autonomy === "dispatch")
      for (const field of ["nightBudget", "nightWindow"] as const)
        if (input[field] === undefined)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `autonomy "dispatch" requires ${field}`,
          });
    for (const [client, binding] of Object.entries(input.clients)) {
      if (!providerSchema.safeParse(client).success)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["clients", client],
          message: `Unsupported client: ${client}`,
        });
      // A client's transport is fixed by what it is: a CLI cannot be called over HTTP and a
      // completion API cannot be spawned. An API client has no provider default model.
      const expected = isApiClient(client) ? "openai-compatible-api" : "cli";
      if (binding.transport && binding.transport !== expected)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["clients", client, "transport"],
          message: `Client ${client} uses transport ${expected}`,
        });
      if (binding.toolLoop && !isApiClient(client))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["clients", client, "toolLoop"],
          message: `Client ${client} runs its own tools; toolLoop is for completion clients`,
        });
      if (
        isApiClient(client) &&
        binding.enabled &&
        (!binding.model || binding.model === "provider-managed")
      )
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["clients", client, "model"],
          message: `Client ${client} requires a model`,
        });
    }
    if (
      !input.provider &&
      !input.defaultClient &&
      !Object.entries(input.clients).some(([, binding]) => binding.enabled)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["clients"],
        message: "Profile must select a provider or an enabled client",
      });
    }
  })
  .transform((input) => {
    const provider =
      input.provider ??
      input.defaultClient ??
      (Object.entries(input.clients).find(
        ([, binding]) => binding.enabled,
      )?.[0] as z.infer<typeof providerSchema>);
    const model =
      input.model ?? input.clients[provider]?.model ?? "provider-managed";
    const governance = input.governance ?? {};
    return {
      ...input,
      skills: input.skills.length
        ? input.skills
        : defaultSkillNames(input.role),
      provider,
      model,
      defaultClient: input.defaultClient ?? provider,
      allowedPaths: governance.allowedPaths ?? input.allowedPaths,
      allowedCommands: governance.allowedCommands ?? input.allowedCommands,
      writePolicy: governance.writePolicy ?? input.writePolicy,
    };
  });

export type Profile = z.infer<typeof profileSchema>;

export function selectProfileClient(
  profile: Profile,
  requested?: string,
): Profile {
  const value = requested ?? profile.defaultClient ?? profile.provider;
  const parsed = providerSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Unsupported client: ${value}`);
  const client = parsed.data;
  const binding = profile.clients[client];
  if (Object.keys(profile.clients).length && !binding?.enabled)
    throw new Error(`Client is not enabled for profile: ${client}`);
  // The profile-level model belongs to the profile's own provider. Another client without a
  // model of its own keeps its provider default: since the model became a CLI flag, passing
  // e.g. a Claude model to codex would break the run.
  return {
    ...profile,
    provider: client,
    defaultClient: client,
    model:
      binding?.model ??
      (client === profile.provider ? profile.model : "provider-managed"),
  };
}

// A deterministic identity for the exact configuration a profile had at the moment a
// session was created from it: same fields (including `version`) always hash to the same
// value, so a session can be traced back to the profile shape that produced it even after
// the profile file on disk is later edited. Key order is fixed explicitly rather than
// relying on object insertion order, since callers may construct a Profile in any order.
export function profileIdentity(profile: Profile): string {
  const canonical = {
    name: profile.name,
    description: profile.description,
    version: profile.version,
    provider: profile.provider,
    model: profile.model,
    role: profile.role,
    skills: profile.skills,
    allowedPaths: profile.allowedPaths,
    allowedCommands: profile.allowedCommands,
    writePolicy: profile.writePolicy,
    contextSources: profile.contextSources,
    clients: profile.clients,
    defaultClient: profile.defaultClient,
    memory: profile.memory,
    verification: profile.verification,
    contextCompression: profile.contextCompression,
    instructions: profile.instructions,
    // Only when set, so every earlier identity holds.
    ...(profile.budgetTokens ? { budgetTokens: profile.budgetTokens } : {}),
    ...(profile.autonomy ? { autonomy: profile.autonomy } : {}),
    ...(profile.nightBudget ? { nightBudget: profile.nightBudget } : {}),
    ...(profile.nightWindow ? { nightWindow: profile.nightWindow } : {}),
    // v2-only fields are appended only for v2, so every v1 identity stays what it was and a
    // v1 session can still be resumed after this release.
    ...(profile.schemaVersion >= 2
      ? { schemaVersion: profile.schemaVersion }
      : {}),
    // v3 bundle fields, likewise only for v3, so a v2 identity is unchanged.
    ...(profile.schemaVersion === 3
      ? {
          kind: profile.kind ?? "role",
          triggers: profile.triggers ?? [],
          signals: profile.signals ?? [],
          mcp: profile.mcp ?? [],
          connectors: profile.connectors ?? [],
          composio: profile.composio ?? [],
          plugins: profile.plugins ?? [],
          // T-339 fields join the identity only when set, so every earlier v3 identity holds.
          ...(profile.policies?.length ? { policies: profile.policies } : {}),
          ...(profile.tools?.length ? { tools: profile.tools } : {}),
        }
      : {}),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
