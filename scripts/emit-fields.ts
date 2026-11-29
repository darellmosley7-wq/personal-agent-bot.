import { writeFileSync } from "node:fs";
import { z } from "zod";
import { Actions } from "../server/src/actions";

type Attrs = { name: string; required?: boolean; minLength?: number; maxLength?: number };
type AnyDef = {
  type?: string;
  shape?: Record<string, z.ZodType>;
  innerType?: z.ZodType;
  checks?: Array<{ _zod?: { def?: { check?: string; minimum?: number; maximum?: number } } }>;
};

function defOf(schema: z.ZodType): AnyDef {
  const record = schema as unknown as { def?: AnyDef; _zod?: { def?: AnyDef } };
  return record.def ?? record._zod?.def ?? {};
}

function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (let i = 0; i < 6; i += 1) {
    const kind = defOf(current).type;
    if (kind === "default" || kind === "optional" || kind === "prefault" || kind === "catch") {
      const inner = defOf(current).innerType;
      if (!inner) break;
      current = inner;
      continue;
    }
    break;
  }
  return current;
}

function stringAttrs(name: string, schema: z.ZodType): Attrs {
  const attrs: Attrs = { name };
  const checks = defOf(schema).checks ?? [];
  let min: number | undefined;
  let max: number | undefined;
  for (const check of checks) {
    const info = check._zod?.def;
    if (info?.check === "min_length" && typeof info.minimum === "number") min = info.minimum;
    if (info?.check === "max_length" && typeof info.maximum === "number") max = info.maximum;
  }
  if (min !== undefined) attrs.minLength = min;
  if (max !== undefined) attrs.maxLength = max;
  if ((min ?? 0) >= 1) attrs.required = true;
  return attrs;
}

function fieldsFor(schema: z.ZodType): Record<string, Attrs> {
  const shape = defOf(unwrap(schema)).shape;
  if (!shape) return {};
  const out: Record<string, Attrs> = {};
  for (const [name, field] of Object.entries(shape)) {
    const inner = unwrap(field);
    if (defOf(inner).type === "string") out[name] = stringAttrs(name, inner);
  }
  return out;
}

const snapshot: Record<string, Record<string, Attrs>> = {};
for (const [name, action] of Object.entries(Actions)) {
  snapshot[name] = fieldsFor(action.request);
}

const body =
  "export const snapshot: Record<string, Record<string, { name: string; required?: boolean; minLength?: number; maxLength?: number }>> = " +
  JSON.stringify(snapshot, null, 2) +
  ";\n";
writeFileSync(new URL("../vendor/space-sdk/fields.snapshot.ts", import.meta.url), body);
console.log(`wrote ${Object.keys(snapshot).length} actions`);
