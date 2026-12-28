import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// All amounts are integers in minor units (1 rupee = 100) to avoid rounding errors.
export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS stores (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      country_code TEXT NOT NULL DEFAULT '92',
      currency TEXT NOT NULL DEFAULT 'Rs',
      lang TEXT NOT NULL DEFAULT 'ur',
      wa_sender TEXT UNIQUE,            -- verified number the owner texts the bot from
      wa_phone_number_id TEXT UNIQUE,   -- coexistence: the store's own WhatsApp Business number
      link_code TEXT UNIQUE,
      link_expires INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT,
      note TEXT NOT NULL DEFAULT '',
      due_date TEXT,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS customer_phone
      ON customers(store_id, phone) WHERE archived = 0 AND phone IS NOT NULL;
    CREATE TABLE IF NOT EXISTS wa_messages (
      id INTEGER PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      wamid TEXT NOT NULL,
      customer_id INTEGER REFERENCES customers(id),
      peer TEXT,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('recorded','review','ignored','removed')),
      date TEXT NOT NULL,
      created INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE (store_id, wamid)
    );
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('credit','payment')),
      amount INTEGER NOT NULL CHECK (amount > 0),
      note TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      wa_message_id INTEGER REFERENCES wa_messages(id),
      created INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS entry_customer ON entries(customer_id);
  `);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
