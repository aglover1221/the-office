import Database from "better-sqlite3";

export interface SessionRecord {
  channel_id: string;
  session_id: string;
  name: string | null;
  created_at: string;
  last_used: string;
}

export class SessionStore {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        channel_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_used TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
  }

  getSession(channelId: string): SessionRecord | undefined {
    return this.db
      .prepare("SELECT * FROM sessions WHERE channel_id = ?")
      .get(channelId) as SessionRecord | undefined;
  }

  setSession(channelId: string, sessionId: string, name?: string): void {
    this.db
      .prepare(
        `INSERT INTO sessions (channel_id, session_id, name)
         VALUES (?, ?, ?)
         ON CONFLICT(channel_id) DO UPDATE SET
           session_id = excluded.session_id,
           name = COALESCE(excluded.name, sessions.name),
           last_used = datetime('now')`
      )
      .run(channelId, sessionId, name ?? null);
  }

  touchSession(channelId: string): void {
    this.db
      .prepare("UPDATE sessions SET last_used = datetime('now') WHERE channel_id = ?")
      .run(channelId);
  }

  deleteSession(channelId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE channel_id = ?").run(channelId);
  }

  listSessions(): SessionRecord[] {
    return this.db
      .prepare("SELECT * FROM sessions ORDER BY last_used DESC")
      .all() as SessionRecord[];
  }

  close(): void {
    this.db.close();
  }
}
