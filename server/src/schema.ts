// Drizzle schema for the Personal Agent Bot.
//
// Tables:
//   bot_profile    — singleton row (id = 1): name, avatar, color, personality,
//                    tone/style, custom instructions, greeting, learn toggle.
//   training_notes — knowledge-base facts/rules the user taught the bot.
//   examples       — Q&A pairs the user taught the bot as model answers.
//   memories       — long-term memory: facts learned from conversations
//                    (source = "chat") or added by hand (source = "manual").
//   threads        — saved chat threads.
//   messages       — chat messages; bot messages carry `refs`, a JSON list of
//                    the training/memory items that were used for that reply.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const botProfile = sqliteTable("bot_profile", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  avatar: text("avatar").notNull(),
  color: text("color").notNull(),
  personality: text("personality").notNull(),
  style: text("style").notNull(),
  instructions: text("instructions").notNull().default(""),
  greeting: text("greeting").notNull(),
  learnEnabled: integer("learn_enabled").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const trainingNotes = sqliteTable("training_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  content: text("content").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const examples = sqliteTable("examples", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const memories = sqliteTable("memories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  content: text("content").notNull(),
  source: text("source", { enum: ["chat", "manual"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const threads = sqliteTable("threads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  threadId: integer("thread_id"),
  role: text("role", { enum: ["user", "bot"] }).notNull(),
  content: text("content").notNull(),
  refs: text("refs"),
  activity: text("activity"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const vcFiles = sqliteTable("vc_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  content: text("content").notNull().default(""),
  source: text("source", { enum: ["user", "bot", "terminal"] })
    .notNull()
    .default("user"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const learnedTasks = sqliteTable("learned_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  steps: text("steps").notNull(),
  transcript: text("transcript").notNull(),
  frames: text("frames").notNull().default("[]"),
  noteId: integer("note_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Phone Look & Listen uploads land here first. They are not training until
// the owner reviews the draft and saves a learned task.
export const observations = sqliteTable("observations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionKey: text("session_key").notNull().unique(),
  status: text("status", { enum: ["open", "ready"] }).notNull(),
  transcript: text("transcript").notNull().default(""),
  cues: text("cues").notNull().default("[]"),
  frames: text("frames").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Reminders and recurring prompts. The in-process loop and POST /api/schedules/tick
// both claim rows whose next_run_at has passed.
export const schedules = sqliteTable("schedules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  prompt: text("prompt").notNull(),
  status: text("status", { enum: ["active", "paused", "running", "done"] }).notNull(),
  kind: text("kind", { enum: ["once", "interval", "daily"] }).notNull(),
  runAt: integer("run_at", { mode: "timestamp_ms" }),
  intervalMinutes: integer("interval_minutes"),
  dailyTime: text("daily_time"),
  timezone: text("timezone").notNull().default("America/New_York"),
  nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }),
  lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
  lastOutput: text("last_output"),
  threadId: integer("thread_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Outputs the Android app polls so it can raise a local notification.
export const notifications = sqliteTable("notifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scheduleId: integer("schedule_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Actions queued for the phone. The Android app polls, confirms sensitive ones,
// runs them through the accessibility service, and posts the screen back.
export const phoneActions = sqliteTable("phone_actions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  payload: text("payload").notNull(),
  sensitive: integer("sensitive").notNull().default(0),
  status: text("status", {
    enum: ["pending", "needs_confirm", "done", "failed", "cancelled"],
  }).notNull(),
  result: text("result"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const phoneState = sqliteTable("phone_state", {
  id: integer("id").primaryKey(),
  stopped: integer("stopped").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const vcHistory = sqliteTable("vc_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  command: text("command").notNull(),
  output: text("output").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
