// Database schema (Cloudflare D1 = SQLite).
// The app creates these tables by itself the first time it runs,
// so there is no manual database setup step.

export const SCHEMA = [
  // Small key/value store: the admin password hash, the session signing key,
  // and the email settings the organizer types into the dashboard.
  `CREATE TABLE IF NOT EXISTS settings (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   ) WITHOUT ROWID`,

  // This site runs ONE event. CHECK (id = 1) makes a second row impossible.
  `CREATE TABLE IF NOT EXISTS event (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     title       TEXT    NOT NULL,
     starts_at   TEXT    NOT NULL,              -- '2026-12-05T13:00' (local time of the event)
     venue       TEXT    NOT NULL,
     description TEXT    NOT NULL DEFAULT '',
     organizer   TEXT    NOT NULL DEFAULT '',   -- shown on the pages and in emails
     accent      TEXT    NOT NULL DEFAULT '#1f4e79',   -- theme color
     capacity    INTEGER CHECK (capacity IS NULL OR capacity > 0),   -- NULL = no limit
     is_open     INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1)),
     scan_token  TEXT,                          -- secret in the scanner link. NULL = scanner link is off
     created_at  INTEGER NOT NULL               -- unix seconds
   )`,

  // ticket_id is the PRIMARY KEY of a WITHOUT ROWID table, so a check-in scan
  // is a single B-tree lookup (no second hop from an index to the table).
  `CREATE TABLE IF NOT EXISTS attendees (
     ticket_id     TEXT    PRIMARY KEY,         -- the text inside the QR code
     full_name     TEXT    NOT NULL,
     email         TEXT    NOT NULL UNIQUE,     -- one ticket per email
     organization  TEXT    NOT NULL,
     contact_no    TEXT    NOT NULL,
     registered_at INTEGER NOT NULL,            -- unix seconds
     source        TEXT    NOT NULL DEFAULT 'online' CHECK (source IN ('online', 'walkin')),
     email_status  TEXT    NOT NULL DEFAULT 'pending'
                   CHECK (email_status IN ('pending', 'sent', 'failed', 'off')),
     email_error   TEXT,
     checked_in    INTEGER NOT NULL DEFAULT 0 CHECK (checked_in IN (0, 1)),
     checkin_time  INTEGER
   ) WITHOUT ROWID`,

  // Small partial index: makes "how many are checked in?" instant.
  `CREATE INDEX IF NOT EXISTS idx_attendees_checked
     ON attendees (checked_in) WHERE checked_in = 1`,
];
