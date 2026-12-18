import { Database } from "bun:sqlite"
import { chmodSync, existsSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

import type { StateMode } from "./config"

export interface ContextRecord {
  id: number
  name: string
  description: string
  summary: string
  mode: StateMode
  deletedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface ContextStats extends ContextRecord {
  noteCount: number
  mergeCount: number
  lastItemAt: number | null
}

export type ItemKind = "merge" | "note"

export interface ItemRecord {
  id: number
  contextId: number
  kind: ItemKind
  content: string
  sourceSessionId: string | null
  sourceDirectory: string | null
  sourceProject: string | null
  sourceModel: string | null
  firstMessageId: string | null
  lastMessageId: string | null
  messageCount: number
  createdAt: number
}

export interface ItemMeta {
  sessionId?: string
  directory?: string
  project?: string
  model?: string
  firstMessageId?: string
  lastMessageId?: string
  messageCount?: number
}

function validateMeta(meta: ItemMeta): void {
  if (meta.sessionId !== undefined && typeof meta.sessionId !== "string") {
    throw new Error("meta.sessionId must be a string")
  }
  if (meta.directory !== undefined && typeof meta.directory !== "string") {
    throw new Error("meta.directory must be a string")
  }
  if (meta.project !== undefined && typeof meta.project !== "string") {
    throw new Error("meta.project must be a string")
  }
  if (meta.model !== undefined && typeof meta.model !== "string") {
    throw new Error("meta.model must be a string")
  }
  if (meta.firstMessageId !== undefined && typeof meta.firstMessageId !== "string") {
    throw new Error("meta.firstMessageId must be a string")
  }
  if (meta.lastMessageId !== undefined && typeof meta.lastMessageId !== "string") {
    throw new Error("meta.lastMessageId must be a string")
  }
  if (meta.messageCount !== undefined && (typeof meta.messageCount !== "number" || !Number.isFinite(meta.messageCount))) {
    throw new Error("meta.messageCount must be a finite number")
  }
}

export interface RecordSummaryInput {
  contextId: number
  generated: string
  meta: ItemMeta
  keepMerges: number
  cursor?: { sessionId: string; lastMessageId: string }
}

export interface RecordSummaryResult {
  itemId: number
  /** Summary now stored on the context (merged in append mode). */
  summary: string
}

const CONTEXT_COLUMNS = `
  id, name, description, summary, mode,
  deleted_at AS deletedAt, created_at AS createdAt, updated_at AS updatedAt
`

const CONTEXT_COLUMNS_C = `
  c.id, c.name, c.description, c.summary, c.mode,
  c.deleted_at AS deletedAt, c.created_at AS createdAt, c.updated_at AS updatedAt
`

const ITEM_COLUMNS = `
  id, context_id AS contextId, kind, content,
  source_session_id AS sourceSessionId, source_directory AS sourceDirectory,
  source_project AS sourceProject, source_model AS sourceModel,
  first_message_id AS firstMessageId, last_message_id AS lastMessageId,
  message_count AS messageCount, created_at AS createdAt
`

const ITEM_COLUMNS_I = `
  i.id, i.context_id AS contextId, i.kind, i.content,
  i.source_session_id AS sourceSessionId, i.source_directory AS sourceDirectory,
  i.source_project AS sourceProject, i.source_model AS sourceModel,
  i.first_message_id AS firstMessageId, i.last_message_id AS lastMessageId,
  i.message_count AS messageCount, i.created_at AS createdAt
`

const SCHEMA = `
CREATE TABLE IF NOT EXISTS contexts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'rolling' CHECK (mode IN ('rolling', 'append')),
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  context_id INTEGER NOT NULL REFERENCES contexts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('merge', 'note')),
  content TEXT NOT NULL,
  source_session_id TEXT,
  source_directory TEXT,
  source_project TEXT,
  source_model TEXT,
  first_message_id TEXT,
  last_message_id TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS items_context_kind ON items(context_id, kind, id DESC);

CREATE TABLE IF NOT EXISTS summary_cursors (
  session_id TEXT NOT NULL,
  context_id INTEGER NOT NULL REFERENCES contexts(id) ON DELETE CASCADE,
  last_message_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, context_id)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(content, content='items', content_rowid='id');

CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_au AFTER UPDATE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, content) VALUES ('delete', old.id, old.content);
  INSERT INTO items_fts(rowid, content) VALUES (new.id, new.content);
END;
`

export class Store {
  readonly file: string
  private db: Database
  private fts: boolean

  constructor(file: string) {
    this.file = file
    if (file !== ":memory:") {
      const directory = dirname(file)
      if (!existsSync(directory)) {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        try {
          chmodSync(directory, 0o700)
        } catch {
          // Best effort; the parent may be managed by OpenCode.
        }
      }
    }
    this.db = new Database(file, { create: true, strict: true })
    this.db.exec("PRAGMA journal_mode = WAL")
    this.db.exec("PRAGMA synchronous = NORMAL")
    this.db.exec("PRAGMA foreign_keys = ON")
    this.db.exec("PRAGMA busy_timeout = 5000")
    this.db.exec(SCHEMA)
    this.fts = this.setupFts()
    this.setSchemaVersion(1)
  }

  private setupFts(): boolean {
    try {
      this.db.exec(FTS_SCHEMA)
      return true
    } catch (error) {
      console.warn("[global-contexts] FTS5 no disponible; la búsqueda usará LIKE", error)
      return false
    }
  }

  private setSchemaVersion(version: number): void {
    try {
      this.db.exec(`PRAGMA user_version = ${version}`)
    } catch {
      // Non fatal: data_version drives sync, user_version is informational.
    }
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      // Already closed.
    }
  }

  get hasFts(): boolean {
    return this.fts
  }

  // --- meta ---------------------------------------------------------------

  getMeta(key: string): string | undefined {
    const row = this.db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null
    return row?.value
  }

  setMeta(key: string, value: string): void {
    this.db
      .query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value)
  }

  dataVersion(): number {
    const raw = this.getMeta("data_version")
    const value = raw ? Number(raw) : 0
    return Number.isFinite(value) ? value : 0
  }

  /** Increments the global catalog/state version. Safe inside transactions. */
  private bumpVersion(): void {
    this.db
      .query(
        `INSERT INTO meta(key, value) VALUES ('data_version', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
      )
      .run()
  }

  // --- contexts -----------------------------------------------------------

  find(name: string, options: { includeDeleted?: boolean } = {}): ContextRecord | undefined {
    const sql = options.includeDeleted
      ? `SELECT ${CONTEXT_COLUMNS} FROM contexts WHERE name = ?`
      : `SELECT ${CONTEXT_COLUMNS} FROM contexts WHERE name = ? AND deleted_at IS NULL`
    return (this.db.query(sql).get(name) as ContextRecord | null) ?? undefined
  }

  getById(id: number): ContextRecord | undefined {
    return (this.db.query(`SELECT ${CONTEXT_COLUMNS} FROM contexts WHERE id = ?`).get(id) as ContextRecord | null) ?? undefined
  }

  ensure(name: string, mode: StateMode): { context: ContextRecord; created: boolean } {
    const existing = this.find(name)
    if (existing) return { context: existing, created: false }
    const deleted = this.find(name, { includeDeleted: true })
    if (deleted) throw new Error(`El contexto «${name}» está en la papelera; usa /contexts restore ${name}`)
    const now = Date.now()
    const result = this.db
      .query("INSERT INTO contexts(name, description, summary, mode, created_at, updated_at) VALUES (?, '', '', ?, ?, ?)")
      .run(name, mode, now, now)
    this.bumpVersion()
    const context = this.getById(Number(result.lastInsertRowid))
    if (!context) throw new Error(`No se pudo crear el contexto «${name}»`)
    return { context, created: true }
  }

  list(options: { includeDeleted?: boolean } = {}): ContextStats[] {
    const where = options.includeDeleted ? "" : "WHERE c.deleted_at IS NULL"
    const rows = this.db
      .query(
        `SELECT ${CONTEXT_COLUMNS_C},
           (SELECT COUNT(*) FROM items i WHERE i.context_id = c.id AND i.kind = 'note') AS noteCount,
           (SELECT COUNT(*) FROM items i WHERE i.context_id = c.id AND i.kind = 'merge') AS mergeCount,
           (SELECT MAX(created_at) FROM items i WHERE i.context_id = c.id) AS lastItemAt
         FROM contexts c ${where}
         ORDER BY c.updated_at DESC, c.name ASC`,
      )
      .all() as ContextStats[]
    return rows
  }

  setMode(contextId: number, mode: StateMode): void {
    this.db.query("UPDATE contexts SET mode = ?, updated_at = ? WHERE id = ?").run(mode, Date.now(), contextId)
    this.bumpVersion()
  }

  setDescription(contextId: number, description: string): void {
    this.db
      .query("UPDATE contexts SET description = ?, updated_at = ? WHERE id = ?")
      .run(description, Date.now(), contextId)
    this.bumpVersion()
  }

  softDelete(name: string): ContextRecord | undefined {
    const context = this.find(name)
    if (!context) return undefined
    const now = Date.now()
    const tx = this.db.transaction(() => {
      this.db.query("UPDATE contexts SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, context.id)
      this.bumpVersion()
    })
    tx()
    return { ...context, deletedAt: now, updatedAt: now }
  }

  restore(name: string): ContextRecord | undefined {
    const context = this.find(name, { includeDeleted: true })
    if (!context || context.deletedAt === null) return undefined
    const now = Date.now()
    const tx = this.db.transaction(() => {
      this.db.query("UPDATE contexts SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, context.id)
      this.bumpVersion()
    })
    tx()
    return { ...context, deletedAt: null, updatedAt: now }
  }

  purge(name: string): ContextRecord | undefined {
    const context = this.find(name, { includeDeleted: true })
    if (!context) return undefined
    const tx = this.db.transaction(() => {
      this.db.query("DELETE FROM contexts WHERE id = ?").run(context.id)
      this.bumpVersion()
    })
    tx()
    return context
  }

  // --- items --------------------------------------------------------------

  notes(contextId: number): ItemRecord[] {
    return this.db
      .query(`SELECT ${ITEM_COLUMNS} FROM items WHERE context_id = ? AND kind = 'note' ORDER BY id ASC`)
      .all(contextId) as ItemRecord[]
  }

  merges(contextId: number, limit: number): ItemRecord[] {
    return this.db
      .query(`SELECT ${ITEM_COLUMNS} FROM items WHERE context_id = ? AND kind = 'merge' ORDER BY id DESC LIMIT ?`)
      .all(contextId, limit) as ItemRecord[]
  }

  allItems(contextId: number, limit: number): ItemRecord[] {
    return this.db
      .query(`SELECT ${ITEM_COLUMNS} FROM items WHERE context_id = ? ORDER BY id DESC LIMIT ?`)
      .all(contextId, limit) as ItemRecord[]
  }

  recordSummary(input: RecordSummaryInput): RecordSummaryResult {
    if (typeof input.generated !== "string" || input.generated.trim().length === 0) {
      throw new Error("El resumen generado no puede estar vacío")
    }
    validateMeta(input.meta)
    const tx = this.db.transaction(() => {
      const context = this.getById(input.contextId)
      if (!context) throw new Error("El contexto no existe")
      const now = Date.now()
      const summary =
        context.mode === "append"
          ? context.summary
            ? `${context.summary}\n\n---\n\n${input.generated}`
            : input.generated
          : input.generated
      this.db.query("UPDATE contexts SET summary = ?, updated_at = ? WHERE id = ?").run(summary, now, context.id)
      const result = this.insertItem(context.id, "merge", input.generated, input.meta, now)
      this.pruneMerges(context.id, input.keepMerges)
      if (input.cursor) {
        this.db
          .query(
            `INSERT INTO summary_cursors(session_id, context_id, last_message_id, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(session_id, context_id) DO UPDATE SET
               last_message_id = excluded.last_message_id,
               updated_at = excluded.updated_at`,
          )
          .run(input.cursor.sessionId, context.id, input.cursor.lastMessageId, now)
      }
      this.bumpVersion()
      return { itemId: result, summary }
    })
    return tx()
  }

  addNote(input: { contextId: number; text: string; meta: ItemMeta }): number {
    if (typeof input.text !== "string" || input.text.trim().length === 0) {
      throw new Error("El texto de la nota no puede estar vacío")
    }
    validateMeta(input.meta)
    const tx = this.db.transaction(() => {
      const now = Date.now()
      const id = this.insertItem(input.contextId, "note", input.text, input.meta, now)
      this.db.query("UPDATE contexts SET updated_at = ? WHERE id = ?").run(now, input.contextId)
      this.bumpVersion()
      return id
    })
    return tx()
  }

  private insertItem(contextId: number, kind: ItemKind, content: string, meta: ItemMeta, now: number): number {
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("El contenido del ítem no puede estar vacío")
    }
    validateMeta(meta)
    const result = this.db
      .query(
        `INSERT INTO items(
           context_id, kind, content, source_session_id, source_directory, source_project, source_model,
           first_message_id, last_message_id, message_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        contextId,
        kind,
        content,
        meta.sessionId ?? null,
        meta.directory ?? null,
        meta.project ?? null,
        meta.model ?? null,
        meta.firstMessageId ?? null,
        meta.lastMessageId ?? null,
        meta.messageCount ?? 0,
        now,
      )
    return Number(result.lastInsertRowid)
  }

  private pruneMerges(contextId: number, keep: number): void {
    const limit = Math.max(1, Math.trunc(keep))
    this.db
      .query(
        `DELETE FROM items
         WHERE context_id = ?
           AND kind = 'merge'
           AND id NOT IN (
             SELECT id FROM items WHERE context_id = ? AND kind = 'merge' ORDER BY id DESC LIMIT ?
           )`,
      )
      .run(contextId, contextId, limit)
  }

  // --- cursors ------------------------------------------------------------

  getCursor(sessionId: string, contextId: number): string | undefined {
    const row = this.db
      .query("SELECT last_message_id AS lastMessageId FROM summary_cursors WHERE session_id = ? AND context_id = ?")
      .get(sessionId, contextId) as { lastMessageId: string } | null
    return row?.lastMessageId
  }

  /** Advances the cursor without storing a new summary (used when nothing changed). */
  setCursor(sessionId: string, contextId: number, lastMessageId: string): void {
    this.db
      .query(
        `INSERT INTO summary_cursors(session_id, context_id, last_message_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, context_id) DO UPDATE SET
           last_message_id = excluded.last_message_id,
           updated_at = excluded.updated_at`,
      )
      .run(sessionId, contextId, lastMessageId, Date.now())
  }

  // --- search -------------------------------------------------------------

  search(contextId: number, query: string, limit = 5): ItemRecord[] {
    if (typeof query !== "string" || query.trim().length === 0) return []

    const terms = query
      .split(/\s+/)
      .map((term) => term.replace(/["*:^()\-]/g, "").trim())
      .filter(Boolean)
      .slice(0, 8)
    if (terms.length === 0) return []

    if (this.fts) {
      try {
        const match = terms.map((term) => `"${term}"`).join(" AND ")
        return this.db
          .query(
            `SELECT ${ITEM_COLUMNS_I}
             FROM items_fts f JOIN items i ON i.id = f.rowid
             WHERE items_fts MATCH ? AND i.context_id = ?
             ORDER BY rank LIMIT ?`,
          )
          .all(match, contextId, limit) as ItemRecord[]
      } catch {
        // Malformed FTS expression: fall through to LIKE.
      }
    }

    const sanitized = query.replace(/[\\%_]/g, (char) => `\\${char}`)
    const pattern = `%${sanitized}%`
    return this.db
      .query(
        `SELECT ${ITEM_COLUMNS} FROM items
         WHERE context_id = ? AND kind IN ('merge', 'note') AND content LIKE ? ESCAPE '\\'
         ORDER BY id DESC LIMIT ?`,
      )
      .all(contextId, pattern, limit) as ItemRecord[]
  }
}
