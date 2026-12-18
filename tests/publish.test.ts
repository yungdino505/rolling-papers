// T6 — publishing a bundle: sign in order, publish each, record what every relay said.
//
// The runner is injected, so these tests sign and publish nothing. The real amy path is
// exercised by `bun run sign-draft` and `bun run publish-test`.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import type { AmyResult } from "../src/amyRunner";
import { signEvent, type Runner } from "../src/publish";
import { clearRelayCache } from "../src/relays";
import { clearPubkeyCache } from "../src/identity";
import { addressOf, podcastEpisode } from "../src/lane";
import { specEventId } from "../src/verify";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";
const dir = mkdtempSync(join(tmpdir(), "rolling-papers-publish-"));
let app: ReturnType<typeof createApp>;
let base = "";
let calls: string[] = [];
let signedTags: string[][][] = [];

const context = {
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
};

const bundle = {
  context,
  events: {
    article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Bonus notes." } },
    note: { enabled: true, attach: true, reference: true, fields: { body: "New episode is up." } },
  },
};

function postConfirm(): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
    body: JSON.stringify({ confirm: true }),
  };
}

function runner(publishResult: unknown, publishCode = 0): Runner {
  return async (opts): Promise<AmyResult> => {
    const verb = opts.argv[0]!;
    calls.push(verb);

    if (verb === "decode") {
      return { code: 0, stdout: "", stderr: "", json: { type: "npub", pubkey: HEX } };
    }
    if (verb === "fetch") {
      return {
        code: 0,
        stdout: "",
        stderr: "",
        json: { count: 1, events: [{ id: "1".repeat(64), created_at: 1, kind: 10002, tags: [["r", "wss://relay.primal.net/"]] }] },
      };
    }
    if (verb === "event") {
      const tagIndex = opts.argv.indexOf("--tags");
      const tags = JSON.parse(opts.argv[tagIndex + 1]!) as string[][];
      signedTags.push(tags);
      const kind = Number(opts.argv[opts.argv.indexOf("--kind") + 1]);
      const content = opts.argv[opts.argv.indexOf("--content") + 1] ?? "";
      // Build a spec-valid event: the app recomputes the id before publishing.
      const partial = { pubkey: HEX, created_at: 1796778000, kind, tags, content };
      const event = { id: specEventId(partial), ...partial };
      return { code: 0, stdout: "", stderr: "", json: { event, published: false } };
    }
    return { code: publishCode, stdout: "", stderr: "", json: publishResult };
  };
}

async function saveDraft(bundleBody: unknown): Promise<string> {
  const res = await fetch(`${base}/api/drafts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
    body: JSON.stringify({ bundle: bundleBody }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(body));
  return body.draft.id;
}

beforeAll(() => {
  clearRelayCache();
  clearPubkeyCache();
  app = createApp({
    dbPath: join(dir, "test.db"),
    port: 0,
    account: "fixture-test",
    feed: null,
    runner: runner({
      published_to: ["wss://relay.primal.net/"],
      rejected_by: [{ relay: "wss://nos.lol/", reason: "disconnected before OK" }],
    }),
    identities: [
      { id: "test", name: "Test key", npub: "npub1test", account: "fixture-test" },
    ],
  });
  base = app.server.url.origin;
});

beforeEach(() => {
  calls = [];
  signedTags = [];
});

afterAll(() => {
  app.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows keeps the WAL files briefly */
  }
});

describe("publishing a bundle", () => {
  test("signs both events, then publishes both, reporting per relay", async () => {
    const id = await saveDraft(bundle);
    const res = await fetch(`${base}/api/drafts/${id}/publish`, postConfirm());
    expect(res.status).toBe(201);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.results.map((r: { id: string }) => r.id)).toEqual(["article", "note"]);
    for (const result of body.results) {
      expect(result.published_to).toEqual(["wss://relay.primal.net/"]);
      expect(result.rejected_by[0].relay).toBe("wss://nos.lol/");
    }

    // npub → hex, one relay lookup, two signatures, two publishes.
    expect(calls).toEqual(["decode", "fetch", "event", "event", "publish", "publish"]);
  });

  test("the note is built after the article and carries its address", async () => {
    const id = await saveDraft(bundle);
    await fetch(`${base}/api/drafts/${id}/publish`, postConfirm());

    // signedTags[0] is the article, signedTags[1] the note.
    const articleTags = signedTags[0]!;
    const dTag = articleTags.find((t) => t[0] === "d")![1];
    const noteTags = signedTags[1]!;
    expect(noteTags.find((t) => t[0] === "a")?.[1]).toBe(addressOf(30023, HEX, dTag!));
  });

  test("an excluded event is never signed", async () => {
    const id = await saveDraft({
      context,
      events: {
        ...bundle.events,
        article: { ...bundle.events.article, enabled: false },
        // the note cannot link to an article that is not in the bundle
        note: { ...bundle.events.note, reference: false },
      },
    });
    await fetch(`${base}/api/drafts/${id}/publish`, postConfirm());
    expect(calls.filter((c) => c === "event").length).toBe(1);
  });

  test("the publishes are recorded against the draft", async () => {
    const id = await saveDraft(bundle);
    await fetch(`${base}/api/drafts/${id}/publish`, postConfirm());
    const { publishes } = await (await fetch(`${base}/api/drafts/${id}/publishes`)).json();
    expect(publishes.length).toBe(2);
    expect(publishes.every((p: { published_to: string[] }) => p.published_to.length === 1)).toBe(true);
    // Which account sent it travels with the row: the database outlives the paired key, so the
    // Published list must not credit these to whatever npub is paired next.
    expect(publishes.every((p: { npub: string }) => p.npub === "npub1test")).toBe(true);
  });

  test("an unconfirmed publish is refused and nothing is signed", async () => {
    const id = await saveDraft(bundle);
    // Token present, confirmation absent: the 400 is about confirmation, not the token.
    const res = await fetch(`${base}/api/drafts/${id}/publish`, {
      method: "POST",
      headers: { "x-rolling-papers-token": app.sessionToken },
    });
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("publishing a draft that does not exist is a 404", async () => {
    expect((await fetch(`${base}/api/drafts/nope/publish`, postConfirm())).status).toBe(404);
  });
});

describe("when every relay refuses", () => {
  test("each event reports its refusals and the run is not ok", async () => {
    const failing = createApp({
      dbPath: join(dir, "failing.db"),
      port: 0,
      account: "fixture-test",
      feed: null,
      identities: [{ id: "test", name: "Test key", npub: "npub1test", account: "fixture-test" }],
      runner: runner(
        {
          error: "rejected",
          detail: "every relay refused",
          published_to: [],
          rejected_by: [{ relay: "wss://relay.primal.net/", reason: "pow: insufficient" }],
        },
        1,
      ),
    });

    try {
      const failingBase = failing.server.url.origin;
      const saved = await fetch(`${failingBase}/api/drafts`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
        body: JSON.stringify({ bundle }),
      });
      const draftId = (await saved.json()).draft.id;

      const res = await fetch(`${failingBase}/api/drafts/${draftId}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": failing.sessionToken },
        body: JSON.stringify({ confirm: true }),
      });
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.results.every((r: { ok: boolean }) => r.ok === false)).toBe(true);
      expect(body.errors[0].message).toContain("every relay refused");
    } finally {
      failing.close();
    }
  });
});

// Added 2026-12-14: the signer decides who signs. A signer whose active account has changed
// signs a perfectly valid event with a key nobody chose, and every other check in the path —
// id, content, tags — would pass. So the key that came back is compared with the selected one.
describe("the key that actually signed", () => {
  const other = "a".repeat(64);
  const built = {
    id: "note",
    kind: 1,
    label: "Note",
    enabled: true,
    attach: false,
    tags: [] as string[][],
    summary: [] as string[],
    content: "a note",
    errors: [],
  };

  function runnerSigningWith(pubkey: string): Runner {
    return async (opts): Promise<AmyResult> => {
      const kind = Number(opts.argv[opts.argv.indexOf("--kind") + 1]);
      const content = opts.argv[opts.argv.indexOf("--content") + 1] ?? "";
      const partial = { pubkey, created_at: 1796778000, kind, tags: [], content };
      return { code: 0, stdout: "", stderr: "", json: { event: { id: specEventId(partial), ...partial }, published: false } };
    };
  }

  const opts = { lane: podcastEpisode, bundle: { context: {}, events: {} }, account: "fixture", pubkeyHex: HEX, relays: [] };

  test("a different key is refused, and named", async () => {
    const out = await signEvent(opts, built, runnerSigningWith(other));
    expect(out.ok).toBe(false);
    expect(out.errors[0]!.where).toBe("pubkey");
    expect(out.errors[0]!.message).toContain(other.slice(0, 8));
    expect(out.errors[0]!.message).toContain(HEX.slice(0, 8));
  });

  test("an event with no pubkey at all is refused", async () => {
    const runner = async (o: Parameters<Runner>[0]): Promise<AmyResult> => {
      const kind = Number(o.argv[o.argv.indexOf("--kind") + 1]);
      const content = o.argv[o.argv.indexOf("--content") + 1] ?? "";
      const partial = { pubkey: "", created_at: 1, kind, tags: [], content };
      return { code: 0, stdout: "", stderr: "", json: { event: { id: specEventId(partial), ...partial }, published: false } };
    };
    const out = await signEvent(opts, built, runner);
    expect(out.ok).toBe(false);
    expect(out.errors[0]!.where).toBe("pubkey");
  });

  test("the selected key passes", async () => {
    const out = await signEvent(opts, built, runnerSigningWith(HEX));
    expect(out.ok).toBe(true);
    expect(out.event?.pubkey).toBe(HEX);
  });
});
