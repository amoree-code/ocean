// Runs the app against the fixture service instead of the real Ocean API (T-347 S6).
//
//   node packages/companion/scripts/fixture.mjs           start the fixture, print how to launch
//   node packages/companion/scripts/fixture.mjs --launch  also start the debug binary against it
//
// Then type in this terminal: `add` queues a safe item, `risky` an irreversible money item,
// `run` starts a run, `done` / `fail` ends it, `list` shows what the app called. Nothing here reaches the real service: the fixture refuses
// the real port, and the debug app refuses it too. Use an isolated HOME so settings stay apart.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { queueItem, startFixture } from "../tests/fixture/server.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const binary = join(here, "src-tauri/target/debug/ocean-companion");
const home = process.env.FIXTURE_HOME || "/tmp/ocean-fixture-home";

const fixture = await startFixture({ items: [queueItem()] });
const env = {
  OCEAN_COMPANION_TEST_PORT: String(fixture.port),
  OCEAN_COMPANION_TEST_TOKEN: fixture.token,
};
console.log(`fixture on 127.0.0.1:${fixture.port} (one item queued)`);

if (process.argv.includes("--launch")) {
  mkdirSync(home, { recursive: true });
  const app = spawn(binary, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      ...env,
      HOME: home,
      OCEAN_ROOT: join(home, "ocean"),
    },
  });
  app.on("exit", (code) => {
    console.log(`app exited (${code})`);
    fixture.close().then(() => process.exit(0));
  });
} else {
  // The token is made fresh for this fixture and dies with it; it opens nothing else.
  console.log("launch the debug binary with:");
  console.log(
    `  HOME=${home} OCEAN_ROOT=${home}/ocean OCEAN_COMPANION_TEST_PORT=${env.OCEAN_COMPANION_TEST_PORT} OCEAN_COMPANION_TEST_TOKEN=${env.OCEAN_COMPANION_TEST_TOKEN} ${binary}`,
  );
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const word = line.trim();
  if (word === "add") console.log("queued", fixture.add(queueItem()).actionId);
  else if (word === "risky")
    console.log(
      "queued",
      fixture.add(
        queueItem({
          op: "pay_invoice",
          reversible: false,
          money: true,
          newRecipient: true,
        }),
      ).actionId,
    );
  else if (word === "run" || word === "done" || word === "fail") {
    const run = fixture.run(
      { run: "running", done: "done", fail: "failed" }[word],
    );
    console.log(run ? `${run.runId} ${run.state}` : "no run is running");
  } else if (word === "list")
    for (const r of fixture.state.requests)
      console.log(r.method, r.path, r.body ? JSON.stringify(r.body) : "");
  else if (word) console.log("commands: add, risky, run, done, fail, list");
});
process.on("SIGINT", () => fixture.close().then(() => process.exit(0)));
