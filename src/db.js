import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createTursoClient } from './turso.js';

export const defaultDbPath = () =>
  resolve(process.env.DATA_DIR ?? './data', 'study-ai.db');

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS notes (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    filename      TEXT NOT NULL,
    mime_type     TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL,
    content       TEXT NOT NULL,
    char_count    INTEGER NOT NULL,
    page_count    INTEGER NOT NULL DEFAULT 0,
    vision_status TEXT NOT NULL DEFAULT 'none',
    vision_model  TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS note_chunks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id  TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    idx      INTEGER NOT NULL,
    text     TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS note_chunks_note_id ON note_chunks(note_id)`,
  `CREATE TABLE IF NOT EXISTS note_pages (
    note_id     TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    idx         INTEGER NOT NULL,
    mime_type   TEXT NOT NULL,
    width       INTEGER,
    height      INTEGER,
    description TEXT,
    image       BLOB NOT NULL,
    PRIMARY KEY (note_id, idx)
  )`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS note_chunks_fts USING fts5(
    text,
    chunk_id UNINDEXED,
    note_id UNINDEXED,
    tokenize = 'porter unicode61'
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    model      TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    content         TEXT NOT NULL,
    created_at      TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

const MIGRATIONS = [
  ['page_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['vision_status', "TEXT NOT NULL DEFAULT 'none'"],
  ['vision_model', 'TEXT'],
];

function wrapLocalSqlite(raw) {
  return {
    isRemote: false,

    async init() {
      // Schema and migrations run synchronously on open for local databases.
    },

    async exec(sql) {
      raw.exec(sql);
    },

    async batch(statements) {
      if (!statements.length) return [];
      raw.exec('BEGIN');
      try {
        const results = [];
        for (const item of statements) {
          const sql = typeof item === 'string' ? item : item.sql;
          const args = typeof item === 'string' ? [] : (item.args ?? []);
          const info = raw.prepare(sql).run(...args);
          results.push({
            changes: Number(info.changes ?? 0),
            lastInsertRowid: info.lastInsertRowid ?? null,
          });
        }
        raw.exec('COMMIT');
        return results;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },

    prepare(sql) {
      const stmt = raw.prepare(sql);
      return {
        async get(...args) {
          return stmt.get(...args);
        },
        async all(...args) {
          return stmt.all(...args);
        },
        async run(...args) {
          const info = stmt.run(...args);
          return {
            changes: Number(info.changes ?? 0),
            lastInsertRowid: info.lastInsertRowid ?? null,
          };
        },
      };
    },
  };
}

function initLocalSync(raw) {
  for (const sql of SCHEMA_STATEMENTS) raw.exec(sql);
  const columns = new Set(raw.prepare('PRAGMA table_info(notes)').all().map((c) => c.name));
  for (const [name, type] of MIGRATIONS) {
    if (!columns.has(name)) raw.exec(`ALTER TABLE notes ADD COLUMN ${name} ${type}`);
  }
}

async function initRemote(db) {
  await db.batch(SCHEMA_STATEMENTS);
  const info = await db.prepare('PRAGMA table_info(notes)').all();
  const columns = new Set(info.map((c) => c.name));
  const alters = MIGRATIONS
    .filter(([name]) => !columns.has(name))
    .map(([name, type]) => `ALTER TABLE notes ADD COLUMN ${name} ${type}`);
  if (alters.length) await db.batch(alters);
}

export function openDatabase(path) {
  const target = path ?? defaultDbPath();
  if (path !== ':memory:' && process.env.TURSO_DATABASE_URL) {
    const client = createTursoClient({
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
    return {
      ...client,
      init: () => initRemote(client),
    };
  }

  if (target !== ':memory:') mkdirSync(dirname(target), { recursive: true });
  const raw = new DatabaseSync(target);
  if (target !== ':memory:') raw.exec('PRAGMA journal_mode = WAL');
  raw.exec('PRAGMA foreign_keys = ON');
  initLocalSync(raw);
  return wrapLocalSqlite(raw);
}

export const now = () => new Date().toISOString();
