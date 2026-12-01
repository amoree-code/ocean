import { learnFromSession } from "@ocean/brain/memory/lesson-learning.js";
import {
  addLesson,
  effectiveConfidence,
  listLessons,
  migrateLegacyLessons,
  readLesson,
  setLessonStatus,
} from "@ocean/brain/memory/lessons.js";
import {
  coreSkillReports,
  syncCoreSkills,
} from "@ocean/connect/skills/core-skill-sync.js";
import {
  copyClientSkills,
  linkClientSkills,
  populateSkillHub,
  skillDuplicates,
  skillProfileReport,
  skillSurfaceReport,
} from "@ocean/connect/skills/skill-hub.js";
import { projectSignals } from "@ocean/core/shared/repo-signals.js";
import {
  buildSkillIndex,
  loadSkillIndex,
  ROUTE_THRESHOLD,
  routerLine,
  routeSkills,
} from "../../../application/integrations/skill-router.js";
import { defaultSessionStoreFactory } from "../../../composition/runtime.js";

export async function commandSkill(): Promise<void> {
  const action = process.argv[3] ?? "list";
  if (action === "sync")
    console.log(JSON.stringify(await syncCoreSkills(), null, 2));
  else if (action === "hub") {
    const sources = process.argv
      .slice(4)
      .filter((arg) => !arg.startsWith("--"));
    console.log(JSON.stringify(await populateSkillHub(sources), null, 2));
  } else if (action === "copy") {
    console.log(
      JSON.stringify(
        await copyClientSkills({ apply: process.argv.includes("--apply") }),
        null,
        2,
      ),
    );
  } else if (action === "link") {
    console.log(
      JSON.stringify(
        await linkClientSkills({
          apply: process.argv.includes("--apply"),
          all: process.argv.includes("--all"),
        }),
        null,
        2,
      ),
    );
  } else if (action === "doctor") {
    // Core skills per client, then the surface check: every installed client holds the
    // skills Ocean keeps for it (T-319 C5). A gap fails the command.
    const surface = await skillSurfaceReport();
    const profiles = await skillProfileReport();
    const duplicates = await skillDuplicates();
    console.log(
      JSON.stringify(
        { core: await coreSkillReports(), surface, profiles, duplicates },
        null,
        2,
      ),
    );
    for (const { profile, skill } of profiles.missing)
      console.error(
        `NOT CONSISTENT: profile ${profile} names missing skill ${skill}`,
      );
    for (const { profile, skill } of profiles.clientOnly)
      console.error(
        `profile ${profile} names ${skill}, held only by a client (not core or the hub)`,
      );
    for (const { name, error } of profiles.problems)
      console.error(`NOT CONSISTENT: profile ${name} does not load: ${error}`);
    if (profiles.noProfile.length)
      console.error(
        `${profiles.noProfile.length} hub skill(s) in no profile: ${profiles.noProfile.join(", ")}`,
      );
    // A skill loaded twice by one client warns: the model sees two near-identical entries.
    for (const { client, skill, at } of duplicates)
      console.error(
        `DUPLICATE: ${client} loads ${skill} twice: ${at.join(", ")}`,
      );
    if (!profiles.consistent) process.exitCode = 1;
    if (!surface.consistent) {
      for (const row of surface.clients)
        if (row.missing.length)
          console.error(
            `NOT CONSISTENT: ${row.client} lacks ${row.missing.join(", ")} (${row.root})`,
          );
      process.exitCode = 1;
    }
  } else if (action === "list") {
    // [status] filters; any other argument is a lesson id (what a truncated lesson points at).
    const filter = process.argv[4];
    const isStatus =
      filter === "candidate" || filter === "active" || filter === "retired";
    const lessons =
      filter && !isStatus
        ? [await readLesson(filter)].filter((lesson) => lesson !== null)
        : await listLessons(isStatus ? { status: filter } : {});
    if (filter && !isStatus && !lessons.length) {
      console.error(`Lesson not found: ${filter}`);
      process.exitCode = 1;
    } else
      console.log(
        JSON.stringify(
          lessons.map((lesson) => ({
            ...lesson,
            effectiveConfidence: Number(effectiveConfidence(lesson).toFixed(4)),
          })),
          null,
          2,
        ),
      );
  } else if (action === "observe" || action === "learn") {
    // Scores one closed session into the lessons store (the same step closeout runs).
    const sessionId = process.argv[4];
    if (!sessionId && action === "observe")
      console.log(
        JSON.stringify(await listLessons({ status: "candidate" }), null, 2),
      );
    else if (!sessionId) {
      console.error("Usage: ocean skill learn <session-id>");
      process.exitCode = 1;
    } else {
      const store = await defaultSessionStoreFactory();
      try {
        const learning = await learnFromSession(store, sessionId);
        console.log(JSON.stringify(learning, null, 2));
        // Lessons come only from verified sessions (T-323); say so instead of silently learning nothing.
        if (!learning.score.verified)
          console.error(
            `Session ${sessionId} is not verified: no lessons were learned from it.`,
          );
      } finally {
        store.close();
      }
    }
  } else if (action === "add") {
    const [id, name, ...instructions] = process.argv.slice(4);
    if (!id || !name || !instructions.length) {
      console.error("Usage: ocean skill add <id> <name> <instructions>");
      process.exitCode = 1;
    } else
      console.log(
        JSON.stringify(
          await addLesson({ id, title: name, body: instructions.join(" ") }),
          null,
          2,
        ),
      );
  } else if (action === "review") {
    // The owner's call: promoted activates a lesson without waiting for the replay eval,
    // rejected retires it. Run `ocean memory reindex` afterwards so runs can find it.
    const [id, status] = process.argv.slice(4);
    if (!id || (status !== "promoted" && status !== "rejected")) {
      console.error("Usage: ocean skill review <id> promoted|rejected");
      process.exitCode = 1;
    } else
      console.log(
        JSON.stringify(
          await setLessonStatus(
            id,
            status === "promoted" ? "active" : "retired",
          ),
          null,
          2,
        ),
      );
  } else if (action === "migrate") {
    console.log(JSON.stringify(await migrateLegacyLessons(), null, 2));
  } else if (action === "route") {
    // What the prompt hook would name for a message, with the near misses (T-325).
    const args = process.argv.slice(4);
    const value = (flag: string) => {
      const at = args.indexOf(flag);
      return at >= 0 ? args[at + 1] : undefined;
    };
    const valued = new Set(["--client", "--cwd"]);
    const message = args
      .filter((arg, i) => !arg.startsWith("--") && !valued.has(args[i - 1]))
      .join(" ");
    if (!message.trim()) {
      console.error(
        "Usage: ocean skill route <message> [--client claude|codex|gemini|qwen] [--cwd <dir>] [--rebuild] [--json]",
      );
      process.exitCode = 1;
      return;
    }
    const index = args.includes("--rebuild")
      ? await buildSkillIndex()
      : await loadSkillIndex();
    const result = routeSkills(index, message, {
      signals: await projectSignals(value("--cwd") ?? process.cwd()),
      client: value("--client") ?? "claude",
    });
    if (args.includes("--json"))
      console.log(
        JSON.stringify(
          {
            threshold: ROUTE_THRESHOLD,
            skills: index.skills.length,
            ...result,
          },
          null,
          2,
        ),
      );
    else {
      console.log(
        result.matches.length
          ? routerLine(result.matches)
          : `No skill above the threshold (${ROUTE_THRESHOLD}).`,
      );
      for (const item of result.candidates)
        console.log(
          `  ${item.score.toFixed(1).padStart(5)}  ${item.name}  [${item.why.join(", ")}]`,
        );
    }
  } else {
    console.error(
      "Usage: ocean skill sync|doctor|list [status|id]|observe [session-id]|add|review <id> promoted|rejected|migrate|route <message>",
    );
    process.exitCode = 1;
  }
}
