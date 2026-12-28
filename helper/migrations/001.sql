CREATE TABLE entries (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,  -- never reused, safe for later tables
  id         TEXT NOT NULL UNIQUE,               -- UUID v4
  type       TEXT NOT NULL CHECK (type IN ('til','fix','read','task')),
  text       TEXT NOT NULL CHECK (length(trim(text)) > 0 AND length(text) <= 100000),
  source     TEXT CHECK (source IS NULL OR length(source) <= 2048),
  shareable  INTEGER NOT NULL DEFAULT 0 CHECK (shareable IN (0,1)),
  created_at TEXT NOT NULL,                      -- UTC, ISO 8601
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX entries_created ON entries(created_at);
CREATE INDEX entries_type ON entries(type, created_at);

CREATE TABLE entry_tags (
  entry_seq INTEGER NOT NULL REFERENCES entries(seq) ON DELETE CASCADE,
  tag       TEXT NOT NULL,                       -- lowercase, no leading '#', no spaces
  PRIMARY KEY (entry_seq, tag)
) STRICT, WITHOUT ROWID;
CREATE INDEX entry_tags_tag ON entry_tags(tag);
