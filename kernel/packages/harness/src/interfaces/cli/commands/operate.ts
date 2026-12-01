import { runOperateCommand } from "../operate-command.js";

export async function commandOperate(): Promise<void> {
  const args = process.argv.slice(3);
  const text = (args[0] === "--" ? args.slice(1) : args).join(" ");
  await runOperateCommand(text);
}
