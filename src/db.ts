// Drafts live here and nowhere else. One SQLite file is the archive (V2 decision 1).
//
// The lane is stored by id + conventions version with the field values as JSON, so a draft
// composed under conventions v1 can still be read after the lane changes — it just gets
// re-validated knowingly against the version it was written with.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
/** A saved bundle. Shape is the lane's business, not the database's. */
export type StoredBundle = Record<string, unknown>;

export interface DraftRow {
  id: string;
  lane: string;
  conventions: number;
  fields: StoredBundle;
  created_at: number;
  updated_at: number;
}

export type Db = Database;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS publishes (
      event_id    TEXT PRIMARY KEY,
      draft_id    TEXT NOT NULL,
      kind        INTEGER NOT NULL,
      npub        TEXT NOT NULL DEFAULT '',
      published_to TEXT NOT NULL,
      rejected_by TEXT NOT NULL,
      event_json  TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
  `);

  // Which account sent an event is part of the record, not an extra. This database outlives a
  // paired key — forgetting an identity removes the key, not the history — so without this the
  // Published list credits one npub's events to whatever npub was paired next. Rows written
  // before the column existed keep '' and read as "account not recorded" in the app, because
  // the truth is that we did not store it. (OUTSTANDING.md, published list, item 3.)
  const publishColumns = db.query<{ name: string }, []>("PRAGMA table_info(publishes)").all();
  if (!publishColumns.some((c) => c.name === "npub")) {
    db.exec("ALTER TABLE publishes ADD COLUMN npub TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS drafts (
      id          TEXT PRIMARY KEY,
      lane        TEXT NOT NULL,
      conventions INTEGER NOT NULL,
      fields      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
  `);
  return db;
}

export function saveDraft(
  db: Db,
  input: { id?: string; lane: string; conventions: number; fields: StoredBundle },
): DraftRow {
  const now = Date.now();
  const id = input.id ?? crypto.randomUUID();
  const existing = getDraft(db, id);

  db.query(
    `INSERT INTO drafts (id, lane, conventions, fields, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(id) DO UPDATE SET
       fields = excluded.fields,
       conventions = excluded.conventions,
       updated_at = excluded.updated_at`,
  ).run(id, input.lane, input.conventions, JSON.stringify(input.fields), existing?.created_at ?? now, now);

  return getDraft(db, id)!;
}

export function getDraft(db: Db, id: string): DraftRow | null {
  const row = db
    .query<{ id: string; lane: string; conventions: number; fields: string; created_at: number; updated_at: number }, [string]>(
      `SELECT id, lane, conventions, fields, created_at, updated_at FROM drafts WHERE id = ?1`,
    )
    .get(id);
  if (!row) return null;
  return { ...row, fields: JSON.parse(row.fields) as StoredBundle };
}

export function listDrafts(db: Db, limit = 50): DraftRow[] {
  const rows = db
    .query<{ id: string; lane: string; conventions: number; fields: string; created_at: number; updated_at: number }, [number]>(
      `SELECT id, lane, conventions, fields, created_at, updated_at
         FROM drafts ORDER BY updated_at DESC LIMIT ?1`,
    )
    .all(limit);
  return rows.map((r) => ({ ...r, fields: JSON.parse(r.fields) as StoredBundle }));
}

export function deleteDraft(db: Db, id: string): boolean {
  const res = db.query(`DELETE FROM drafts WHERE id = ?1`).run(id);
  return res.changes > 0;
}

export interface PublishRow {
  event_id: string;
  draft_id: string;
  kind: number;
  /** The npub that signed and sent it. Empty only on rows written before it was recorded. */
  npub: string;
  published_to: string[];
  rejected_by: Array<{ relay: string; reason: string }>;
  event_json: string;
  created_at: number;
}

/** The record of what actually went out. A draft is intent; this is the artifact. */
export function savePublish(
  db: Db,
  input: {
    event_id: string;
    draft_id: string;
    kind: number;
    npub: string;
    published_to: string[];
    rejected_by: Array<{ relay: string; reason: string }>;
    eventJson: string;
  },
): PublishRow {
  db.query(
    `INSERT INTO publishes (event_id, draft_id, kind, npub, published_to, rejected_by, event_json, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(event_id) DO UPDATE SET
       draft_id = excluded.draft_id,
       kind = excluded.kind,
       npub = excluded.npub,
       published_to = excluded.published_to,
       rejected_by = excluded.rejected_by`,
  ).run(
    input.event_id,
    input.draft_id,
    input.kind,
    input.npub,
    JSON.stringify(input.published_to),
    JSON.stringify(input.rejected_by),
    input.eventJson,
    Date.now(),
  );
  return getPublish(db, input.event_id)!;
}

export function getPublish(db: Db, eventId: string): PublishRow | null {
  const row = db
    .query<{ event_id: string; draft_id: string; kind: number; npub: string; published_to: string; rejected_by: string; event_json: string; created_at: number }, [string]>(
      `SELECT event_id, draft_id, kind, npub, published_to, rejected_by, event_json, created_at
         FROM publishes WHERE event_id = ?1`,
    )
    .get(eventId);
  if (!row) return null;
  return {
    ...row,
    published_to: JSON.parse(row.published_to) as string[],
    rejected_by: JSON.parse(row.rejected_by) as Array<{ relay: string; reason: string }>,
  };
}

export function listPublishes(db: Db, draftId: string): PublishRow[] {
  const rows = db
    .query<{ event_id: string; draft_id: string; kind: number; npub: string; published_to: string; rejected_by: string; event_json: string; created_at: number }, [string]>(
      `SELECT event_id, draft_id, kind, npub, published_to, rejected_by, event_json, created_at
         FROM publishes WHERE draft_id = ?1 ORDER BY created_at DESC`,
    )
    .all(draftId);
  return rows.map((r) => ({
    ...r,
    published_to: JSON.parse(r.published_to) as string[],
    rejected_by: JSON.parse(r.rejected_by) as Array<{ relay: string; reason: string }>,
  }));
}

/**
 * Everything published from this machine, newest first — drafts and settings alike. The Published
 * table reads this rather than walking drafts, because a relay list or a profile belongs to no
 * draft and would otherwise never appear in the record of what went out.
 */
export function listRecentPublishes(db: Db, limit = 20): PublishRow[] {
  const rows = db
    .query<{ event_id: string; draft_id: string; kind: number; npub: string; published_to: string; rejected_by: string; event_json: string; created_at: number }, [number]>(
      `SELECT event_id, draft_id, kind, npub, published_to, rejected_by, event_json, created_at
         FROM publishes ORDER BY created_at DESC LIMIT ?1`,
    )
    .all(limit);
  return rows.map((r) => ({
    ...r,
    published_to: JSON.parse(r.published_to) as string[],
    rejected_by: JSON.parse(r.rejected_by) as Array<{ relay: string; reason: string }>,
  }));
}
