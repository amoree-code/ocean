const OUTPUT_TAIL = 4_000;
// A test runner prints a failure where it happens, often far above the end of the log.
const FAILURE_LINE = /^\s*(not ok\b|✖)/;

// What a failed command is reported with: its first failures, then how it ended.
export function failureOutput(output: string): string {
  const lines = output.split("\n");
  const at = lines.findIndex((line) => FAILURE_LINE.test(line));
  const tail = output.slice(-OUTPUT_TAIL);
  if (at < 0 || tail.includes(lines[at])) return tail;
  const first = lines
    .slice(at, at + 25)
    .join("\n")
    .slice(0, OUTPUT_TAIL / 2);
  return `${first}\n[...]\n${output.slice(-OUTPUT_TAIL / 2)}`;
}

// The first failing test a command printed, on one line; "" when it printed none.
export function firstFailedTest(output = ""): string {
  const line = output.split("\n").find((entry) => FAILURE_LINE.test(entry));
  return line?.trim().slice(0, 160) ?? "";
}
