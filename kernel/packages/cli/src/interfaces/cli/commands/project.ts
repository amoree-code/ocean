import {
  fillAllProjectProfiles,
  fillProjectProfiles,
} from "@ocean/core/profiles/project-profile-fill.js";
import {
  claudeAccounts,
  matchAccount,
  setAccountLabel,
} from "@ocean/core/shared/claude-accounts.js";
import {
  migrateProjectBindings,
  readClaudeConversations,
  readClaudeProjects,
} from "@ocean/core/shared/project-legacy.js";
import {
  PROJECT_CATEGORIES,
  projectCategory,
  projectGoal,
  readProjectManifest,
  scanProjectManifests,
} from "@ocean/core/shared/project-manifest.js";
import {
  autoRegisterProject,
  bindProject,
  createProject,
  findProject,
  linkNewProject,
  linkProjectAlias,
  moveProject,
  relinkClaudeProjects,
  renameProject,
  renderProjectIndex,
  setProjectGoal,
  unbindProjectPath,
  writeProjectIndex,
} from "@ocean/core/shared/project-register.js";
import {
  findGitRoot,
  listProjectBindings,
  resolveProject,
} from "@ocean/core/shared/project-resolution.js";
import {
  formatNameWarnings,
  projectDoctor,
} from "@ocean/services/projects/project-doctor.js";
import {
  formatProjectLinks,
  projectLinks,
} from "@ocean/services/projects/project-links.js";
import { projectSnippet } from "@ocean/services/projects/project-snippet.js";
import {
  overviewTable,
  projectsOverview,
  writeRegistryBlock,
} from "@ocean/services/projects/projects-overview.js";

export async function commandProject(): Promise<void> {
  const action = process.argv[3] ?? "resolve";
  if (action === "resolve") {
    console.log(
      JSON.stringify(
        await resolveProject(process.argv[4] ?? process.cwd()),
        null,
        2,
      ),
    );
  } else if (action === "bind") {
    const args = process.argv.slice(4);
    const addPath = args.includes("--add");
    const [name, targetPath] = args.filter((arg) => arg !== "--add");
    if (!name || !targetPath) {
      console.error("Usage: ocean project bind <name> <path> [--add]");
      process.exitCode = 1;
    } else {
      const result = await bindProject(name, targetPath, { addPath });
      if (result.created && !result.conflict)
        await fillProjectProfiles(result.binding.id, targetPath);
      console.log(JSON.stringify(result, null, 2));
      if (result.conflict) process.exitCode = 2;
    }
  } else if (action === "list") {
    const flag = process.argv.indexOf("--category");
    const wanted = flag >= 0 ? process.argv[flag + 1] : undefined;
    if (
      flag >= 0 &&
      !(PROJECT_CATEGORIES as readonly string[]).includes(wanted ?? "")
    ) {
      console.error(
        `Usage: ocean project list [--category ${PROJECT_CATEGORIES.join("|")}]`,
      );
      process.exitCode = 1;
      return;
    }
    const { manifests, errors } = await scanProjectManifests();
    for (const { file, error } of errors)
      console.error(`skipped invalid ${file}: ${error}`);
    const categories = new Map<string, string>();
    for (const manifest of manifests) {
      try {
        const category = projectCategory(manifest);
        if (category) categories.set(manifest.id, category);
      } catch (error) {
        console.error(
          `${manifest.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const bindings = (await listProjectBindings())
      .map((binding) => ({
        ...binding,
        gitRoot: binding.gitRoot ?? findGitRoot(binding.path),
        ...(categories.has(binding.id)
          ? { category: categories.get(binding.id) }
          : {}),
      }))
      .filter((binding) => !wanted || binding.category === wanted);
    console.log(JSON.stringify(bindings, null, 2));
    if (errors.length) process.exitCode = 2;
  } else if (action === "register" && process.argv.includes("--profiles")) {
    console.log(JSON.stringify(await fillAllProjectProfiles(), null, 2));
  } else if (action === "register") {
    const result = await autoRegisterProject(process.argv[4] ?? process.cwd(), {
      explicit: true,
    });
    if (result.status === "registered" && result.resolution.status === "bound")
      await fillProjectProfiles(result.projectId, result.resolution.path);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "registered") process.exitCode = 2;
  } else if (action === "unbind") {
    const target = process.argv[4];
    if (!target) {
      console.error("Usage: ocean project unbind <path>");
      process.exitCode = 1;
    } else {
      const result = await unbindProjectPath(target);
      console.log(JSON.stringify(result, null, 2));
      if (!result.removed) process.exitCode = 2;
    }
  } else if (action === "rename") {
    const [from, to] = process.argv.slice(4);
    if (!from || !to) {
      console.error("Usage: ocean project rename <id> <new-id>");
      process.exitCode = 1;
    } else {
      try {
        console.log(JSON.stringify(await renameProject(from, to), null, 2));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    }
  } else if (action === "move") {
    const args = process.argv.slice(4);
    const [id, category] = args.filter((arg) => arg !== "--write");
    if (!id || !category) {
      console.error(
        `Usage: ocean project move <id> <${PROJECT_CATEGORIES.join("|")}> [--write]`,
      );
      process.exitCode = 1;
    } else {
      try {
        console.log(
          JSON.stringify(
            await moveProject(id, category, args.includes("--write")),
            null,
            2,
          ),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    }
  } else if (action === "new") {
    // A project with no code yet (one grown from a note); `bind` adds a path later.
    const [id, category, ...name] = process.argv.slice(4);
    if (!id || !category) {
      console.error(
        `Usage: ocean project new <id> <${PROJECT_CATEGORIES.join("|")}> [display name]`,
      );
      process.exitCode = 1;
    } else {
      try {
        const result = await createProject(id, category, name.join(" ") || id);
        console.log(JSON.stringify(result, null, 2));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    }
  } else if (action === "link") {
    // Another name for a project — a Claude project, an old folder name (T-332).
    const args = process.argv.slice(4);
    const flag = args.indexOf("--new");
    const category = flag >= 0 ? args[flag + 1] : undefined;
    const [name, id] = args.filter(
      (_, index) => flag < 0 || (index !== flag && index !== flag + 1),
    );
    if (!name || (flag < 0 ? !id : !category || id)) {
      console.error(
        `Usage: ocean project link "<name>" <id> | link "<name>" --new <${PROJECT_CATEGORIES.join("|")}>`,
      );
      process.exitCode = 1;
      return;
    }
    try {
      const result =
        flag >= 0
          ? await linkNewProject(
              name,
              category ?? "",
              (await claudeAccounts()).active,
            )
          : await linkProjectAlias(name, id, (await claudeAccounts()).active);
      console.log(JSON.stringify(result, null, 2));
      if (result.conflict) process.exitCode = 2;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
  } else if (action === "snippet") {
    // The lines a Claude Desktop project's instructions carry (T-333).
    const id = await findProject(process.argv[4] ?? "");
    if (!id) {
      console.error("Usage: ocean project snippet <id>");
      process.exitCode = 1;
      return;
    }
    console.log(projectSnippet(id));
  } else if (action === "goal") {
    // What the project is for: shown at the top of the digest a chat gets (T-367).
    const [ref, ...words] = process.argv.slice(4);
    const id = await findProject(ref ?? "");
    if (!id) {
      console.error('Usage: ocean project goal <id> ["<goal>" | --clear]');
      process.exitCode = 1;
      return;
    }
    try {
      if (!words.length) {
        const manifest = await readProjectManifest(id);
        console.log(manifest ? projectGoal(manifest) || "(no goal set)" : "");
      } else {
        const text = words.join(" ");
        const result = await setProjectGoal(
          id,
          words[0] === "--clear" ? "" : text,
        );
        console.log(
          result.goal ? `${id}: ${result.goal}` : `${id}: goal cleared`,
        );
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
  } else if (action === "doctor") {
    // Every way the project names drifted apart, each with its fix (T-332). Advisory: exit 0.
    const warnings = await projectDoctor();
    console.log(
      process.argv.includes("--json")
        ? JSON.stringify(warnings, null, 2)
        : formatNameWarnings(warnings),
    );
  } else if (action === "links") {
    // Where each project is linked: folders, Claude projects, tracker, repo (T-367). Read-only.
    const only = process.argv[4]?.startsWith("--")
      ? undefined
      : process.argv[4];
    const rows = await projectLinks(only);
    if (only && !rows.length) {
      console.error(`No project ${only}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      process.argv.includes("--json")
        ? JSON.stringify(rows, null, 2)
        : formatProjectLinks(rows),
    );
  } else if (action === "relink") {
    await commandRelink(process.argv.slice(4));
  } else if (action === "accounts") {
    await commandAccounts(process.argv.slice(4));
  } else if (action === "migrate") {
    const result = await migrateProjectBindings(
      process.argv.includes("--write"),
    );
    console.log(JSON.stringify(result, null, 2));
  } else if (action === "status") {
    // Every project's git state, open tasks, last session and next action, derived now (T-317).
    const rows = await projectsOverview();
    if (process.argv.includes("--write"))
      console.log(`updated ${await writeRegistryBlock(rows)}`);
    else if (process.argv.includes("--json"))
      console.log(JSON.stringify(rows, null, 2));
    else console.log(overviewTable(rows));
  } else if (action === "index") {
    if (process.argv.includes("--write"))
      console.log(JSON.stringify(await writeProjectIndex(), null, 2));
    else console.log(await renderProjectIndex());
  } else {
    console.error(
      'Usage: ocean project resolve [path]|bind <name> <path> [--add]|register [path]|unbind <path>|rename <id> <new-id>|new <id> <category> [name]|move <id> <category> [--write]|list [--category <name>]|link <name> <id>|link <name> --new <category>|snippet <id>|goal <id> ["<goal>"|--clear]|doctor [--json]|links [<id>] [--json]|accounts [label <account> <label>] [--json]|relink --from <account|unknown> [--to <account>] [--write]|status [--json] [--write]|migrate [--write]|index [--write]',
    );
    process.exitCode = 1;
  }
}

// The Claude accounts signed in on this machine, with the label the owner gave each (T-367).
// `accounts label <account> <label>` names one by its current label or the start of its id.
async function commandAccounts(args: string[]): Promise<void> {
  const view = await claudeAccounts();
  if (args[0] === "label") {
    const [, ref, label] = args;
    const account = ref ? matchAccount(view.accounts, ref) : undefined;
    if (!ref || !label || !account) {
      console.error(
        ref && label
          ? `No single account matches '${ref}'; run: ocean project accounts`
          : "Usage: ocean project accounts label <account> <label>",
      );
      process.exitCode = 1;
      return;
    }
    try {
      await setAccountLabel(account, label);
      console.log(`${account.id.slice(0, 8)} is now '${label.trim()}'`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
    return;
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  if (!view.accounts.length) {
    console.log(
      "No Claude accounts found (Claude Desktop not installed or never signed in).",
    );
    return;
  }
  for (const account of view.accounts)
    console.log(
      `${account.id.slice(0, 8)}  org ${account.org.slice(0, 8)}  ${account.label ?? "(no label)"}${account.active ? "  ← active" : ""}`,
    );
}

// Copy the Claude project links of one account to another (T-367). Preview unless --write.
async function commandRelink(args: string[]): Promise<void> {
  const value = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const view = await claudeAccounts();
  const fromRef = value("--from");
  const toRef = value("--to");
  const to = toRef ? matchAccount(view.accounts, toRef) : view.active;
  const from =
    fromRef && fromRef !== "unknown"
      ? matchAccount(view.accounts, fromRef)
      : undefined;
  if (!fromRef || (fromRef !== "unknown" && !from) || !to) {
    console.error(
      !fromRef
        ? "Usage: ocean project relink --from <account|unknown> [--to <account>] [--write]"
        : `No single account matches ${!to ? `--to '${toRef ?? "active"}'` : `--from '${fromRef}'`}; run: ocean project accounts`,
    );
    process.exitCode = 1;
    return;
  }
  if (from && from.org === to.org && from.id === to.id) {
    console.error("--from and --to are the same account");
    process.exitCode = 1;
    return;
  }
  const write = args.includes("--write");
  const conversations = Object.values(await readClaudeConversations());
  const plan = await relinkClaudeProjects({
    from,
    to,
    claudeNames: [
      ...(await readClaudeProjects()),
      ...conversations.flatMap((each) =>
        each.projectName ? [each.projectName] : [],
      ),
    ],
    write,
  });
  const target = to.label ?? to.id.slice(0, 8);
  for (const row of plan)
    console.log(`${row.project}  ${row.name}  → ${target}`);
  console.log(
    !plan.length
      ? "Nothing to copy."
      : write
        ? `Copied ${plan.length} link(s) to ${target}, unconfirmed until Claude Desktop on that account lists them. The old account's links are unchanged.`
        : `Preview: ${plan.length} link(s) would be copied to ${target}. Run again with --write to apply.`,
  );
}
