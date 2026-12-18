import { eq } from "drizzle-orm";
import type { BotDb } from "./db";
import * as schema from "./schema";

const KINDS = new Set(["launch", "tap", "type", "scroll", "key", "read"]);

const SENSITIVE_APP =
  /bank|chase|wells|venmo|paypal|cash\s*app|coinbase|robinhood|wallet|capital\s*one|american express|\bamex\b|\bciti\b|fidelity|schwab|zelle|crypto|payment/i;
const SENSITIVE_ACT =
  /\b(password|passcode|pin code|one-time|otp|send|pay|payment|transfer|delete|uninstall|purchase|buy now|confirm payment)\b/i;

export type PhonePayload = Record<string, unknown>;

export function actionIsSensitive(kind: string, payload: PhonePayload): boolean {
  const blob = `${kind} ${JSON.stringify(payload)}`;
  if (SENSITIVE_APP.test(blob)) return true;
  if (SENSITIVE_ACT.test(blob)) return true;
  if (kind === "type") {
    const field = String(payload.field ?? payload.selector ?? "");
    if (/password|passcode|pin/i.test(field)) return true;
  }
  return false;
}

async function stopped(db: BotDb): Promise<boolean> {
  const rows = await db.select().from(schema.phoneState).where(eq(schema.phoneState.id, 1)).limit(1);
  return rows[0]?.stopped === 1;
}

async function setStopped(db: BotDb, value: boolean): Promise<void> {
  const now = new Date();
  const rows = await db.select().from(schema.phoneState).where(eq(schema.phoneState.id, 1)).limit(1);
  if (rows[0]) {
    await db.update(schema.phoneState).set({ stopped: value ? 1 : 0, updatedAt: now }).where(eq(schema.phoneState.id, 1));
    return;
  }
  await db.insert(schema.phoneState).values({ id: 1, stopped: value ? 1 : 0, updatedAt: now });
}

function parsePayload(raw: string): PhonePayload {
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as PhonePayload;
  } catch {
    /* stored payload was not an object */
  }
  return {};
}

export async function enqueuePhoneAction(
  db: BotDb,
  input: { kind: string; payload?: PhonePayload; sensitive?: boolean },
): Promise<{ id: number | null; status: string; sensitive: boolean; message: string }> {
  const kind = input.kind.trim();
  if (!KINDS.has(kind)) throw new Error("That phone action isn't supported.");
  if (await stopped(db)) {
    return { id: null, status: "stopped", sensitive: false, message: "Phone control is stopped. Resume it in the Personal Agent app." };
  }
  const payload = input.payload ?? {};
  const sensitive = input.sensitive === true || actionIsSensitive(kind, payload);
  const now = new Date();
  const inserted = await db
    .insert(schema.phoneActions)
    .values({
      kind,
      payload: JSON.stringify(payload).slice(0, 4000),
      sensitive: sensitive ? 1 : 0,
      status: sensitive ? "needs_confirm" : "pending",
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.phoneActions.id });
  const id = inserted[0]?.id ?? null;
  if (!id) throw new Error("Could not queue that phone action.");
  if (sensitive) {
    return {
      id,
      status: "needs_confirm",
      sensitive: true,
      message: "Waiting for you to confirm this on your phone. It touches something sensitive, so it will not run until you tap Confirm.",
    };
  }
  const finished = await waitForPhone(db, id, 5_000);
  if (finished && (finished.status === "done" || finished.status === "failed" || finished.status === "cancelled")) {
    return {
      id,
      status: finished.status,
      sensitive: false,
      message: finished.status === "done" ? "The phone did that." : `The phone reported ${finished.status}.`,
    };
  }
  return { id, status: "pending", sensitive: false, message: "Queued. The phone will do this when Phone Control is on." };
}

async function waitForPhone(db: BotDb, id: number, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const rows = await db.select().from(schema.phoneActions).where(eq(schema.phoneActions.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    if (row.status === "done" || row.status === "failed" || row.status === "cancelled") return row;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const rows = await db.select().from(schema.phoneActions).where(eq(schema.phoneActions.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function pollPhone(db: BotDb) {
  const isStopped = await stopped(db);
  if (isStopped) return { stopped: true, actions: [] as Array<Record<string, unknown>> };
  const rows = await db.select().from(schema.phoneActions).orderBy(schema.phoneActions.id);
  const open = rows.filter((row) => row.status === "pending" || row.status === "needs_confirm").slice(0, 8);
  return {
    stopped: false,
    actions: open.map((row) => ({
      id: row.id,
      kind: row.kind,
      payload: parsePayload(row.payload),
      sensitive: row.sensitive === 1,
      status: row.status,
    })),
  };
}

export async function finishPhoneAction(
  db: BotDb,
  input: { id: number; ok: boolean; screen?: unknown; error?: string; cancelled?: boolean },
): Promise<{ ok: true }> {
  const rows = await db.select().from(schema.phoneActions).where(eq(schema.phoneActions.id, input.id)).limit(1);
  const row = rows[0];
  if (!row) throw new Error("That phone action no longer exists.");
  const status = input.cancelled ? "cancelled" : input.ok ? "done" : "failed";
  const result = JSON.stringify({
    ok: input.ok,
    error: (input.error ?? "").slice(0, 500),
    screen: input.screen ?? null,
  }).slice(0, 20_000);
  await db
    .update(schema.phoneActions)
    .set({ status, result, updatedAt: new Date() })
    .where(eq(schema.phoneActions.id, input.id));
  return { ok: true };
}

export async function stopPhone(db: BotDb): Promise<{ ok: true }> {
  await setStopped(db, true);
  const now = new Date();
  const rows = await db.select().from(schema.phoneActions);
  for (const row of rows) {
    if (row.status === "pending" || row.status === "needs_confirm") {
      await db.update(schema.phoneActions).set({ status: "cancelled", updatedAt: now }).where(eq(schema.phoneActions.id, row.id));
    }
  }
  return { ok: true };
}

export async function resumePhone(db: BotDb): Promise<{ ok: true }> {
  await setStopped(db, false);
  return { ok: true };
}

export async function phoneStatus(db: BotDb) {
  const isStopped = await stopped(db);
  const rows = await db.select().from(schema.phoneActions);
  const pending = rows.filter((row) => row.status === "pending" || row.status === "needs_confirm").length;
  return { stopped: isStopped, pending };
}

export async function phoneResult(db: BotDb, id: number): Promise<unknown> {
  const rows = await db.select().from(schema.phoneActions).where(eq(schema.phoneActions.id, id)).limit(1);
  const row = rows[0];
  if (!row?.result) return null;
  try {
    return JSON.parse(row.result) as unknown;
  } catch {
    return null;
  }
}
