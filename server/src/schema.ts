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

export const vcHistory = sqliteTable("vc_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  command: text("command").notNull(),
  output: text("output").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
