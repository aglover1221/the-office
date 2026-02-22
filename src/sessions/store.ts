import Database from "better-sqlite3";

export interface SessionRecord {
  channel_id: string;
  session_id: string;
  name: string | null;
  created_at: string;
  last_used: string;
}

export interface AgentRecord {
  id: string;
  name: string;
  description: string | null;
  channel_id: string;
  webhook_id: string;
  webhook_token: string;
  session_id: string | null;
  created_at: string;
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

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        channel_id TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        webhook_token TEXT NOT NULL,
        session_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(name, channel_id)
      )
    `);
  }

  // --- Sessions ---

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

  // --- Agents ---

  createAgent(agent: {
    id: string;
    name: string;
    description?: string;
    channelId: string;
    webhookId: string;
    webhookToken: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO agents (id, name, description, channel_id, webhook_id, webhook_token)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(agent.id, agent.name, agent.description ?? null, agent.channelId, agent.webhookId, agent.webhookToken);
  }

  getAgent(id: string): AgentRecord | undefined {
    return this.db
      .prepare("SELECT * FROM agents WHERE id = ?")
      .get(id) as AgentRecord | undefined;
  }

  getAgentByName(name: string, channelId: string): AgentRecord | undefined {
    return this.db
      .prepare("SELECT * FROM agents WHERE LOWER(name) = LOWER(?) AND channel_id = ?")
      .get(name, channelId) as AgentRecord | undefined;
  }

  listAgents(channelId?: string): AgentRecord[] {
    if (channelId) {
      return this.db
        .prepare("SELECT * FROM agents WHERE channel_id = ? ORDER BY created_at")
        .all(channelId) as AgentRecord[];
    }
    return this.db
      .prepare("SELECT * FROM agents ORDER BY created_at")
      .all() as AgentRecord[];
  }

  updateAgentSession(agentId: string, sessionId: string): void {
    this.db
      .prepare("UPDATE agents SET session_id = ? WHERE id = ?")
      .run(sessionId, agentId);
  }

  deleteAgent(id: string): void {
    this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  }

  close(): void {
    this.db.close();
  }
}
