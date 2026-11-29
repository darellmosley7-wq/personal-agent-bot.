CREATE TABLE learned_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  steps TEXT NOT NULL,
  transcript TEXT NOT NULL,
  frames TEXT NOT NULL DEFAULT '[]',
  note_id INTEGER,
  created_at INTEGER NOT NULL
);
