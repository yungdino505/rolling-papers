// The publishes table has to say which account sent an event, including on a database that was
// written before the column existed. That database outlives a paired key: forgetting an identity
// removes the key, not the record, so the old rows have to stay readable and stay honest.

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPublishes, openDb, savePublish } from "../src/db";

const dir = mkdtempSync(join(tmpdir(), "rolling-papers-db-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const event = {
  event_id: "a".repeat(64),
  draft_id: "draft-1",
  kind: 1,
  npub: "npub1current",
  published_to: ["wss://relay.primal.net/"],
  rejected_by: [],
  eventJson: JSON.stringify({ id: "a".repeat(64), kind: 1 }),
};

describe("publishes", () => {
  test("records the account that sent an event, and returns it with the row", () => {
    const db = openDb(join(dir, "fresh.db"));
    savePublish(db, event);
    const [row] = listPublishes(db, "draft-1");
    expect(row?.npub).toBe("npub1current");
    db.close();
  });

  test("a table written before the column existed gains it, and old rows read as unrecorded", () => {
    const path = join(dir, "old.db");
    const old = new Database(path, { create: true });
    old.exec(`
      CREATE TABLE publishes (
        event_id    TEXT PRIMARY KEY,
        draft_id    TEXT NOT NULL,
        kind        INTEGER NOT NULL,
        published_to TEXT NOT NULL,
        rejected_by TEXT NOT NULL,
        event_json  TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      );
    `);
    old.exec(`
      INSERT INTO publishes (event_id, draft_id, kind, published_to, rejected_by, event_json, created_at)
      VALUES ('${"b".repeat(64)}', 'draft-1', 1, '[]', '[]', '{}', 1)
    `);
    old.close();

    const db = openDb(path);
    // The row survives, unchanged and unattributed — "" means "we did not record it then".
    expect(listPublishes(db, "draft-1").map((r) => r.npub)).toEqual([""]);
    // And the column is writable afterwards, so the next publish is attributed.
    savePublish(db, event);
    const byEvent = new Map(listPublishes(db, "draft-1").map((r) => [r.event_id, r.npub]));
    expect(byEvent.get(event.event_id)).toBe("npub1current");
    expect(byEvent.get("b".repeat(64))).toBe("");
    db.close();
  });

  test("re-recording the same event keeps the account with it", () => {
    const db = openDb(join(dir, "conflict.db"));
    savePublish(db, event);
    savePublish(db, { ...event, npub: "npub1other", published_to: ["wss://nos.lol/"] });
    const [row] = listPublishes(db, "draft-1");
    expect(row?.npub).toBe("npub1other");
    expect(row?.published_to).toEqual(["wss://nos.lol/"]);
    db.close();
  });
});
