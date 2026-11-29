// Privileged handlers: host capabilities the sandboxed action worker can't do.
//
// runJs executes the user's JavaScript with Bun in a throwaway temp folder,
// with a minimal environment (no secrets), a hard 5-second timeout, and
// captured stdout/stderr. Nothing persists after the run.

import {
  DefaultIntrinsics,
  getQuickJS,
  shouldInterruptAfterDeadline,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten";
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";

export const Privileged = definePrivilegedContracts({
  runJs: {
    request: z.object({ code: z.string().min(1).max(50000) }),
    response: z.object({ output: z.string() }),
    timeoutMs: 15000,
  },
});

// The Muse host used to spawn Bun on a temp file, which can read the server,
// the environment, and the disk. The same contract now runs inside QuickJS:
// no process, no filesystem, an 8 MB cap, and a 5-second interrupt.
let quickModule: Promise<QuickJSWASMModule> | null = null;

function loadQuick(): Promise<QuickJSWASMModule> {
  if (!quickModule) quickModule = getQuickJS();
  return quickModule;
}

async function runInSandbox(code: string): Promise<string> {
  const QuickJS = await loadQuick();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 5000));
  const context = runtime.newContext({ intrinsics: { ...DefaultIntrinsics } });
  const globalHandle = context.global;
  let logFn: QuickJSHandle | null = null;
  const logs: string[] = [];
  try {
    logFn = context.newFunction("log", (handle) => {
      if (logs.length >= 200) return;
      const text = context.getString(handle);
      logs.push(text.length > 2000 ? `${text.slice(0, 2000)}…` : text);
    });
    context.setProp(globalHandle, "__log", logFn);
    context
      .unwrapResult(
        context.evalCode(
          `globalThis.console = {
            log: (...args) => globalThis.__log(args.map((value) => {
              if (typeof value === "string") return value;
              try { return JSON.stringify(value); } catch (error) { return String(value); }
            }).join(" "))
          };
          console.error = console.log;
          console.warn = console.log;
          console.info = console.log;`,
          "prelude.js",
          { type: "global", strict: true },
        ),
      )
      .dispose();
    const evaluated = context.evalCode(code, "user.js", { type: "global", strict: true });
    if (evaluated.error) {
      const dumped = context.dump(evaluated.error);
      evaluated.error.dispose();
      const message =
        dumped && typeof dumped === "object" && "message" in dumped ? String(dumped.message) : "The code failed.";
      const friendly = /interrupt/i.test(message) ? "(exited — it may have hit the 5-second limit)" : message;
      return [logs.join("\n"), friendly].filter((part) => part.length > 0).join("\n").slice(0, 8000);
    }
    const dumped = context.dump(evaluated.value);
    evaluated.value.dispose();
    const result =
      dumped === undefined || dumped === "undefined"
        ? ""
        : typeof dumped === "string"
          ? dumped
          : JSON.stringify(dumped);
    const parts = [logs.join("\n"), result].filter((part) => part.length > 0);
    const output = parts.join("\n").slice(0, 8000);
    return output || "(ran with no output — add console.log to see results)";
  } catch (error) {
    const message = error instanceof Error ? error.message : "The code failed.";
    if (/interrupt/i.test(message)) return "(exited — it may have hit the 5-second limit)";
    return `Error: ${message}`.slice(0, 8000);
  } finally {
    logFn?.dispose();
    globalHandle.dispose();
    context.dispose();
    runtime.dispose();
  }
}

export const PrivilegedHandlers = definePrivilegedHandlers(Privileged, {
  async runJs(args) {
    return { output: await runInSandbox(args.code) };
  },
});
