ALTER TABLE messages ADD COLUMN activity TEXT;
--> statement-breakpoint
CREATE TABLE schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  kind TEXT NOT NULL,
  run_at INTEGER,
  interval_minutes INTEGER,
  daily_time TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_output TEXT,
  thread_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE phone_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  sensitive INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE phone_state (
  id INTEGER PRIMARY KEY,
  stopped INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
