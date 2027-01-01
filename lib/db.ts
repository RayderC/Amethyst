import Database from 'better-sqlite3'
import path from 'path'
import fs from 'fs'

const dbPath = process.env.DATABASE_PATH || path.resolve(process.cwd(), 'amethyst.db')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })

/** Opens the database and brings its tables up to date. */
function open(): Database.Database {
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      tech_stack TEXT NOT NULL DEFAULT '[]',
      github_url TEXT NOT NULL DEFAULT '',
      live_url TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      gallery TEXT NOT NULL DEFAULT '[]',
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  try {
    db.exec(`ALTER TABLE projects ADD COLUMN gallery TEXT NOT NULL DEFAULT '[]'`)
  } catch { /* column already exists */ }

  try {
    db.exec(`ALTER TABLE projects ADD COLUMN youtube_url TEXT NOT NULL DEFAULT ''`)
  } catch { /* column already exists */ }

  try {
    db.exec(`ALTER TABLE users RENAME COLUMN email TO username`)
  } catch { /* already renamed or column doesn't exist */ }

  try {
    db.exec(`ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0`)
  } catch { /* column already exists */ }

  try {
    db.exec(`ALTER TABLE users ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))`)
  } catch { /* column already exists */ }

  // Bumped when an admin resets a password, which signs that person out of every device.
  try {
    db.exec(`ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`)
  } catch { /* column already exists */ }

  // The last username an admin gave this person, kept once they pick their own. Accounts in the apps are only ever
  // matched by this one: otherwise someone could rename themselves to reach an account that isn't theirs.
  try {
    db.exec(`ALTER TABLE users ADD COLUMN given_name TEXT NOT NULL DEFAULT ''`)
  } catch { /* column already exists */ }

  db.exec(`
    CREATE TABLE IF NOT EXISTS service_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'General',
      icon_url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS site_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
  `)

  // Sign-in history, for the dashboard and for spotting someone trying your password.
  db.exec(`
    CREATE TABLE IF NOT EXISTS sign_ins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      ip TEXT,
      device TEXT,
      ok INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_sign_ins_user ON sign_ins(user_id, at);
  `)

  // `why`: what was wrong with a sign-in that failed (password, code or passkey).
  try {
    db.exec(`ALTER TABLE sign_ins ADD COLUMN why TEXT NOT NULL DEFAULT ''`)
  } catch { /* column already exists */ }

  // The optional second step at sign-in (lib/secondStep.ts). `apps_locked`: see syncLock in lib/appAccounts.ts.
  for (const sql of [
    `ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN apps_locked INTEGER NOT NULL DEFAULT 0`,
  ]) {
    try { db.exec(sql) } catch { /* column already exists */ }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL,
      transports TEXT NOT NULL DEFAULT '[]',
      rp_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL,
      name TEXT NOT NULL,
      ip TEXT,
      trusted INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (user_id, token)
    );
  `)

  // Phones and browsers that get server alerts (an app or a disk going bad).
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  // What the server-health monitor saw change: an app going down or coming back, a disk getting worse.
  db.exec(`
    CREATE TABLE IF NOT EXISTS health_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT ''
    );
  `)
  // What each person gets in the other apps when they sign in through Amethyst. No row = the defaults:
  // allowed if they already have an account there, role left to the app, same username.
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_access (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      app TEXT NOT NULL,
      access TEXT NOT NULL DEFAULT 'existing',
      role TEXT NOT NULL DEFAULT '',
      role_at INTEGER NOT NULL DEFAULT 0,
      app_username TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (user_id, app)
    );
  `)

  // Changes to people's accounts in an app that wasn't answering, sent when it's back (lib/appAccounts.ts).
  // `error`: the app said no, so it's only kept to show on the Users page.
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app TEXT NOT NULL,
      body TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `)

  // Assistant (local AI through Ollama): saved chats, one row per message.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'New chat',
      model TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ai_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      attachment_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS ai_messages_chat ON ai_messages(chat_id, id);
  `)
  // Assistant v2 tools: an assistant turn's tool calls (JSON), a tool result's tool name and what the
  // page shows for it (JSON), and the approval or question a chat is waiting on (JSON).
  for (const sql of [
    `ALTER TABLE ai_messages ADD COLUMN tool_calls TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE ai_messages ADD COLUMN tool_name TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE ai_messages ADD COLUMN meta TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE ai_chats ADD COLUMN pending TEXT NOT NULL DEFAULT ''`,
  ]) {
    try { db.exec(sql) } catch { /* column already exists */ }
  }
  return db
}

const g = globalThis as unknown as { __amethystDb?: Database.Database }

/**
 * Opened on first use and shared by every part of the server, so a restore can close it and swap the file.
 * The next query opens it again.
 */
const db = new Proxy({} as Database.Database, {
  get(_target, prop) {
    const real = g.__amethystDb ?? (g.__amethystDb = open())
    const value = Reflect.get(real, prop)
    return typeof value === 'function' ? value.bind(real) : value
  },
})

export const DB_PATH = dbPath

/** Closes the database so a restore can swap the file. */
export function closeDb() {
  g.__amethystDb?.close()
  g.__amethystDb = undefined
}

export function getSiteConfig(): Record<string, string> {
  const rows = db.prepare("SELECT key, value FROM site_config").all() as { key: string; value: string }[]
  return Object.fromEntries(rows.map((r) => [r.key, r.value]))
}

export function setSiteConfigKey(key: string, value: string) {
  db.prepare("INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)").run(key, value)
}

export function userCount(): number {
  const row = db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number }
  return row.c
}

export function adminCount(): number {
  const row = db.prepare("SELECT COUNT(*) as c FROM users WHERE is_admin = 1").get() as { c: number }
  return row.c
}

export default db
