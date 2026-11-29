ALTER TABLE bot_profile ADD COLUMN instructions TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE bot_profile ADD COLUMN learn_enabled INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN thread_id INTEGER;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN refs TEXT;
