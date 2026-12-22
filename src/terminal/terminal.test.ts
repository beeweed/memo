import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { TerminalSession } from "./index.ts";
import { sleep } from "../util/async.ts";

test("terminal session executes commands with a real tty", async () => {
  if (process.platform === "win32") return;
  const session = new TerminalSession("test-terminal", { cwd: process.cwd(), cols: 80, rows: 24 });
  let output = "";
  const detach = session.attach(
    (chunk) => {
      output += chunk;
    },
    () => {},
  );

  try {
    await sleep(300);
    // The tty echoes the typed line, so a literal marker would match before the command ran.
    // Splitting the string keeps the echo from containing the marker it prints.
    session.write("printf '%s\\n' '__MYTHOPUS''_TERMINAL__'; tty\n");

    const waitFor = async (pattern: RegExp) => {
      const deadline = Date.now() + 10_000;
      while (!pattern.test(output) && Date.now() < deadline) {
        await sleep(100);
      }
      assert.match(output, pattern);
    };

    await waitFor(/__MYTHOPUS_TERMINAL__/);

    const hasScript = ["/usr/bin/script", "/bin/script", "/usr/local/bin/script"].some((path) => existsSync(path));
    if (hasScript) await waitFor(/\/dev\/(?:pts|ttys)/);
  } finally {
    detach();
    session.dispose();
  }
});
