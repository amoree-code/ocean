import { runAuthCommand } from "../auth-command.js";
import { runClientsCommand } from "../clients-command.js";
import { commandCatalog } from "./catalog.js";
import { commandClient } from "./client.js";
import { router } from "./dispatch.js";
import { commandInstall } from "./install.js";
import { commandUpdateOrRemove } from "./update-remove.js";

// One noun for AI apps. Connecting them to Ocean is `clients status|detect|plan|apply|...`; the
// installed shims and CLIs are `clients list|open|sync|register|enable|disable|manage|doctor|
// vscode-wrapper|test|wrappers` (was `client`; `wrappers` was `client status`), and
// `clients install|update|remove|catalog|auth` (were install, update, remove, catalog, auth).
const keepClient = { keep: commandClient };

export const commandClients = router(
  {
    list: keepClient,
    open: keepClient,
    sync: keepClient,
    register: keepClient,
    enable: keepClient,
    disable: keepClient,
    manage: keepClient,
    doctor: keepClient,
    "vscode-wrapper": keepClient,
    test: keepClient,
    wrappers: { as: "status", run: commandClient },
    install: { drop: commandInstall },
    update: { drop: () => commandUpdateOrRemove("update") },
    remove: { drop: () => commandUpdateOrRemove("remove") },
    catalog: { drop: commandCatalog },
    auth: {
      drop: () => runAuthCommand(process.argv[3] ?? "", process.argv[4] ?? ""),
    },
  },
  () => runClientsCommand(process.argv.slice(3)),
);
