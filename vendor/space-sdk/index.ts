import { z } from "zod";

export { z };

export type Ctx = {
  db: <TSchema extends Record<string, unknown>>() => import("./db-types").AppDatabase<TSchema>;
  invalidateQueries: () => void;
  inference: {
    complete: <T>(
      prompt: string,
      opts: { system?: string; schema: z.ZodType<T>; timeout_secs?: number },
    ) => Promise<T>;
  };
  executePrivileged: <T>(
    contract: { name?: string; request: z.ZodType; response: z.ZodType<T> },
    args: unknown,
  ) => Promise<T>;
};

export type ActionsModule = {
  [key: string]: {
    description?: string;
    request: z.ZodType;
    response: z.ZodType;
    privileged?: readonly unknown[];
    handler: (ctx: Ctx, args: never) => unknown;
  };
};

export function defineAction<TReq extends z.ZodType, TRes extends z.ZodType>(def: {
  description?: string;
  request: TReq;
  response: TRes;
  privileged?: readonly unknown[];
  handler: (ctx: Ctx, args: z.infer<TReq>) => Promise<z.infer<TRes>> | z.infer<TRes>;
}) {
  return def;
}

type PrivilegedDef = {
  request: z.ZodType;
  response: z.ZodType;
  timeoutMs?: number;
};

export function definePrivilegedContracts<T extends Record<string, PrivilegedDef>>(
  defs: T,
): { [K in keyof T]: T[K] & { name: K } } {
  const out = {} as { [K in keyof T]: T[K] & { name: K } };
  for (const key of Object.keys(defs) as Array<keyof T>) {
    const def = defs[key];
    out[key] = { ...def, name: key };
  }
  return out;
}

const handlers = new Map<string, (args: never) => unknown>();

export function definePrivilegedHandlers<
  T extends Record<string, PrivilegedDef>,
  H extends {
    [K in keyof T]: (args: z.infer<T[K]["request"]>) => Promise<z.infer<T[K]["response"]>> | z.infer<T[K]["response"]>;
  },
>(_contracts: T, impl: H): H {
  for (const [name, handler] of Object.entries(impl)) {
    handlers.set(name, handler as (args: never) => unknown);
  }
  return impl;
}

export async function executePrivileged<T>(
  contract: { name?: string; request: z.ZodType; response: z.ZodType<T> },
  args: unknown,
): Promise<T> {
  const name = contract.name;
  const handler = name ? handlers.get(name) : undefined;
  if (!handler) throw new Error("That runner isn't available.");
  const parsed = contract.request.safeParse(args);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Check that code.");
  }
  const result = await handler(parsed.data as never);
  const checked = contract.response.safeParse(result);
  if (!checked.success) throw new Error("The sandbox returned something unexpected.");
  return checked.data;
}
