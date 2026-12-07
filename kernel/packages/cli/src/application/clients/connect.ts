import { readCallLedger } from "@ocean/services/integrations/mcp/call-ledger.js";
import { chatPluginAdded } from "./chat-plugin.js";
import {
  applyClients,
  type ClientEnv,
  defaultClientEnv,
  newBatch,
  planClients,
  readClientState,
  readJournal,
  removeOceanEntries,
  restoreClients,
  unapprove,
} from "./clients.js";
import {
  applyDesktopWatcher,
  planDesktopWatcher,
  restoreDesktopWatcher,
} from "./desktop-watcher.js";
import {
  applyHooks,
  planHooks,
  removeOceanHooks,
  restoreHooks,
} from "./hooks.js";
import { applyNative, planNative, restoreNative } from "./native.js";
import {
  applyOpencodePlugin,
  planOpencodePlugin,
  restoreOpencodePlugin,
} from "./opencode-plugin.js";
import { buildClientStatus, type ClientStatusReport } from "./status.js";

// One client at a time, for the local API (T-349): what connecting or disconnecting it would
// change, doing it, and undoing it. Every write goes through the same functions as
// `ocean clients apply|restore` and `ocean uninstall`.

type ClientChange = { file: string; change: string };

export async function readClientStatus(
  days = 7,
  env?: ClientEnv,
): Promise<ClientStatusReport> {
  const at = env ?? defaultClientEnv();
  return buildClientStatus({
    plans: await planClients(at),
    hooks: await planHooks(at),
    plugins: await planOpencodePlugin(at),
    native: await planNative(at),
    watcher: await planDesktopWatcher({ env: at }),
    chatPlugin: { added: chatPluginAdded() },
    calls: await readCallLedger(),
    days,
  });
}

// A file Ocean will not rewrite itself: connecting leaves that entry to the owner.
async function byHand(id: string, env: ClientEnv): Promise<string[]> {
  return (await planClients(env))
    .filter((plan) => plan.client === id && plan.status === "manual")
    .map(
      (plan) =>
        `${plan.file}: Ocean cannot edit this file safely, add its entry by hand (${plan.reason})`,
    );
}

// What `connectClient` would write. Names files and entry keys only, never their values.
export async function previewConnect(
  id: string,
  env: ClientEnv = defaultClientEnv(),
): Promise<{ changes: ClientChange[]; left: string[] }> {
  const changes: ClientChange[] = [];
  const mine = <T extends { client: string; status: string }>(plans: T[]) =>
    plans.filter((plan) => plan.client === id && plan.status === "change");
  for (const plan of mine(await planClients(env)))
    for (const op of plan.ops)
      changes.push({ file: plan.file ?? "", change: `${op.kind} ${op.key}` });
  for (const hook of mine(await planHooks(env)))
    changes.push({ file: hook.file, change: `add ${hook.event} hook` });
  for (const plugin of mine(await planOpencodePlugin(env)))
    changes.push({ file: plugin.file, change: "write the Ocean plugin" });
  for (const native of mine(await planNative(env)))
    changes.push({
      file: native.file ?? "",
      change: `set ${native.setting ?? "its memory setting"}`,
    });
  for (const watcher of mine(await planDesktopWatcher({ env })))
    changes.push({ file: watcher.file, change: "add the chat watcher" });
  return { changes, left: await byHand(id, env) };
}

export async function connectClient(id: string, env?: ClientEnv) {
  const options = { clients: [id], env };
  const applied = await applyClients(options);
  const batch = applied.batch;
  const results = [
    ...applied.results,
    ...(await applyHooks({ ...options, batch })).results,
    ...(await applyOpencodePlugin({ ...options, batch })).results,
    ...(await applyNative({ ...options, batch })).results,
    ...(await applyDesktopWatcher({ ...options, batch })).results,
  ];
  return {
    batch,
    results,
    left: await byHand(id, env ?? defaultClientEnv()),
  };
}

// Journaled batches that wrote a whole file for this client (OpenCode plugin, chat watcher).
async function fileBatches(id: string): Promise<string[]> {
  const entries = (await readJournal()).filter(
    (entry) =>
      entry.client === id && entry.op === "hook-add" && !entry.restoreOf,
  );
  return [...new Set(entries.map((entry) => entry.batch))];
}

// What `disconnectClient` leaves in place, said plainly.
async function leftBehind(id: string, env: ClientEnv): Promise<string[]> {
  return (await planNative(env))
    .filter((plan) => plan.client === id && plan.status === "current")
    .map(
      (plan) =>
        `${plan.file ?? id}: its memory setting stays as Ocean set it (undo with ocean clients restore)`,
    );
}

export async function previewDisconnect(
  id: string,
  env: ClientEnv = defaultClientEnv(),
): Promise<{ changes: ClientChange[]; left: string[] }> {
  const options = { env, clients: [id], dryRun: true };
  const entries = await removeOceanEntries(options);
  const hooks = await removeOceanHooks(options);
  const file =
    (await planClients(env)).find((plan) => plan.client === id)?.file ?? "";
  const changes = entries.removed.map((item) => ({
    file,
    change: `remove ${item.slice(id.length + 1)}`,
  }));
  for (const item of hooks.removed) {
    const event = item.slice(id.length + 1);
    const hook = (await planHooks(env)).find(
      (plan) => plan.client === id && plan.event === event,
    );
    changes.push({ file: hook?.file ?? "", change: `remove ${event} hook` });
  }
  for (const plugin of await planOpencodePlugin(env))
    if (plugin.client === id && plugin.status === "current")
      changes.push({ file: plugin.file, change: "remove the Ocean plugin" });
  for (const watcher of await planDesktopWatcher({ env }))
    if (watcher.client === id && watcher.status === "current")
      changes.push({ file: watcher.file, change: "remove the chat watcher" });
  return {
    changes,
    left: [...entries.left, ...hooks.left, ...(await leftBehind(id, env))],
  };
}

export async function disconnectClient(id: string, env?: ClientEnv) {
  const at = env ?? defaultClientEnv();
  // The approval goes first: nothing may wire the client again while its files change.
  await unapprove([id]);
  const batch = newBatch();
  const entries = await removeOceanEntries({ env: at, clients: [id], batch });
  const hooks = await removeOceanHooks({ env: at, clients: [id] });
  const removed = [...entries.removed, ...hooks.removed];
  for (const earlier of await fileBatches(id)) {
    removed.push(
      ...(await restoreOpencodePlugin({ batch: earlier, env: at })).restored,
      ...(await restoreDesktopWatcher({ batch: earlier, env: at })).restored,
    );
  }
  return {
    batch,
    removed,
    left: [...entries.left, ...hooks.left, ...(await leftBehind(id, at))],
  };
}

// Undoes one connect batch. A client the restore leaves unwired loses its approval, so the
// undo holds against the next `repair`.
export async function undoClientBatch(batch: string, env?: ClientEnv) {
  const at = env ?? defaultClientEnv();
  const known = (await readJournal()).filter(
    (entry) => entry.batch === batch && !entry.restoreOf,
  );
  if (!known.length) return null;
  const results = [
    await restoreClients({ batch, env: at }),
    await restoreHooks({ batch, env: at }),
    await restoreOpencodePlugin({ batch, env: at }),
    await restoreNative({ batch, env: at }),
    await restoreDesktopWatcher({ batch, env: at }),
  ];
  const touched = new Set(known.map((entry) => entry.client));
  const approved = (await readClientState()).approved;
  await unapprove(
    (await planClients(at))
      .filter(
        (plan) =>
          touched.has(plan.client) &&
          approved[plan.client] &&
          plan.status === "change",
      )
      .map((plan) => plan.client),
  );
  return {
    batch,
    restored: results.flatMap((result) => result.restored),
    conflicts: results.flatMap((result) => result.conflicts),
  };
}
