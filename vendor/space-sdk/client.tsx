import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

export const spaceQueryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});

export function SafeAreaTopScrim({ backgroundColor }: { backgroundColor?: string }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: "env(safe-area-inset-top)",
        background: backgroundColor,
        zIndex: 40,
        pointerEvents: "none",
      }}
    />
  );
}

type ActionDef = { request: z.ZodType; response: z.ZodType };

export type ApiRequest<TApi, K extends keyof TApi> = TApi[K] extends (args: infer A, ...rest: never[]) => unknown
  ? A
  : never;

export type ApiResponse<TApi, K extends keyof TApi> = TApi[K] extends (...args: never[]) => Promise<infer R>
  ? R
  : never;

export function createActionClient<T extends Record<string, ActionDef>>() {
  return new Proxy(
    {} as {
      [K in keyof T]: T[K] extends { request: infer Req extends z.ZodType; response: infer Res extends z.ZodType }
        ? (args: z.input<Req>) => Promise<z.output<Res>>
        : never;
    },
    {
    get(_target, action) {
      if (typeof action !== "string") return undefined;
      return async (args: unknown) => {
        let response: Response;
        try {
          response = await fetch("./actions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action, args: args ?? {} }),
          });
        } catch {
          throw new Error("Can't reach her. Is the server running?");
        }
        const body = (await response.json()) as { error?: string };
        if (!response.ok) throw new Error(body.error || "That didn't work.");
        return body;
      };
    },
  });
}
