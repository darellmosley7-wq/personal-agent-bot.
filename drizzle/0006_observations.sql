CREATE TABLE observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  transcript TEXT NOT NULL DEFAULT '',
  cues TEXT NOT NULL DEFAULT '[]',
  frames TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
