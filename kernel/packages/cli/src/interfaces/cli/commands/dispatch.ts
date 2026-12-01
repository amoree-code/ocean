export type CommandHandler = () => Promise<void> | void;

// Handlers read their arguments from process.argv ([node, main.js, command, ...args]). A merged
// command passes the rest of the line to the handler that used to be a command of its own by
// running it with a rewritten argv, so every handler works unchanged.
export async function withArgs(
  args: string[],
  handler: CommandHandler,
): Promise<void> {
  const saved = process.argv;
  process.argv = [...saved.slice(0, 3), ...args];
  try {
    await handler();
  } finally {
    process.argv = saved;
  }
}

// The words after the command name.
function commandArgs(): string[] {
  return process.argv.slice(3);
}

// Routes `ocean <command> <sub> ...` to a handler by <sub>. A route keeps <sub> as the handler's
// first argument (`keep`), drops it (`drop`), or swaps it for another word (`as`). With no route
// for <sub>, `fallback` gets the line untouched.
export type Route =
  | { keep: CommandHandler }
  | { drop: CommandHandler }
  | { as: string; run: CommandHandler };

export function router(
  routes: Record<string, Route>,
  fallback: CommandHandler,
): CommandHandler {
  return async () => {
    const [sub, ...rest] = commandArgs();
    const route =
      sub !== undefined && Object.hasOwn(routes, sub) ? routes[sub] : undefined;
    if (!route) return fallback();
    if ("keep" in route) return route.keep();
    if ("drop" in route) return withArgs(rest, route.drop);
    return withArgs([route.as, ...rest], route.run);
  };
}
