import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { runAgentTurn } from "./agent";
import type { BotDb } from "./db";
import * as schema from "./schema";

const replySchema = z.object({
  reply: z.string().min(1),
  followUps: z.array(z.string()).default([]),
  fileOps: z.array(z.object({ op: z.string(), name: z.string(), content: z.string().optional() })).default([]),
});

async function remindersThread(db: BotDb): Promise<number> {
  const existing = await db.select().from(schema.threads).where(eq(schema.threads.title, "Reminders")).limit(1);
  const found = existing[0];
  if (found) return found.id;
  const inserted = await db
    .insert(schema.threads)
    .values({ title: "Reminders" })
    .returning({ id: schema.threads.id });
  const created = inserted[0];
  if (!created) throw new Error("Could not open the reminders chat.");
  return created.id;
}

export async function runScheduledJob(db: BotDb, dataDir: string, row: typeof schema.schedules.$inferSelect): Promise<string> {
  const profiles = await db.select().from(schema.botProfile).where(eq(schema.botProfile.id, 1)).limit(1);
  const name = profiles[0]?.name ?? "My Bot";
  const notes = await db.select().from(schema.trainingNotes).orderBy(asc(schema.trainingNotes.id)).limit(8);
  const memories = await db.select().from(schema.memories).orderBy(asc(schema.memories.id)).limit(8);
  const system = [
    `You are ${name}, a personal AI bot running a scheduled task your owner set up.`,
    profiles[0]?.instructions ? `Custom instructions: ${profiles[0].instructions}` : "",
    notes.length > 0 ? `Knowledge your owner taught you:\n${notes.map((note) => `- ${note.content}`).join("\n")}` : "",
    memories.length > 0 ? `Long-term memory:\n${memories.map((memory) => `- ${memory.content}`).join("\n")}` : "",
    "Do the task now. Use web, schedule, and phone tools when they help. Keep the reply short enough to read as a notification.",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const result = await runAgentTurn(`Scheduled task "${row.title}".\n\n${row.prompt}`, {
    system,
    schema: replySchema,
    db,
    dataDir,
    timeout_secs: 60,
  });
  const threadId = await remindersThread(db);
  const now = new Date();
  await db.insert(schema.messages).values({ role: "user", content: row.prompt, threadId, createdAt: now });
  await db.insert(schema.messages).values({
    role: "bot",
    content: result.reply,
    threadId,
    activity: result.activity.length > 0 ? JSON.stringify(result.activity) : null,
    createdAt: now,
  });
  await db.update(schema.threads).set({ updatedAt: now }).where(eq(schema.threads.id, threadId));
  await db.update(schema.schedules).set({ threadId }).where(eq(schema.schedules.id, row.id));
  return result.reply;
}
