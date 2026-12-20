// T5 — bundles persist, and the server decides validity. The page only renders what it says.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { resetSettingsCache } from "../src/settings";
import { clearPubkeyCache } from "../src/identity";
import type { Runner } from "../src/publish";
import type { AmyResult } from "../src/amyRunner";
import { encodeNaddr } from "./naddr";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";
const dir = mkdtempSync(join(tmpdir(), "rolling-papers-test-"));
let app: ReturnType<typeof createApp>;
let base = "";

const context = {
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
};

const bundle = {
  context,
  events: {
    article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Bonus notes." } },
    note: { enabled: true, attach: true, fields: { body: "New episode is up." } },
  },
};

/** Only npub decoding is needed for validation; nothing is signed here. */
const decoder: Runner = async (opts): Promise<AmyResult> => ({
  code: 0,
  stdout: "",
  stderr: "",
  json: opts.argv[0] === "decode" ? { type: "npub", pubkey: HEX } : null,
});

beforeAll(() => {
  // Settings must never land in the machine's real %APPDATA% during a test run: a route that
  // forgot an identity once wrote an empty list into a live config. Point the data folder at the
  // temp dir first, for every test in this file.
  process.env.ROLLING_PAPERS_DATA_DIR = dir;
  resetSettingsCache();
  clearPubkeyCache();
  app = createApp({
    dbPath: join(dir, "test.db"),
    port: 0,
    runner: decoder,
    identities: [{ id: "test", name: "Test key", npub: "npub1test", account: "fixture-test" }],
    feed: {
      title: "Example Show",
      podcastGuid: context.podcastGuid,
      episodes: [
        {
          title: "Detroit Starter Pack",
          guid: context.itemGuid,
          audioUrl: context.audioUrl,
          image: "https://assets.example/ep20-cover.jpg",
        },
      ],
    },
  });
  base = app.server.url.origin;
});

afterAll(() => {
  app.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows keeps the WAL files briefly */
  }
});

function token(): string {
  return app.sessionToken;
}

async function post(body: unknown) {
  return fetch(`${base}/api/drafts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-rolling-papers-token": token() },
    body: JSON.stringify(body),
  });
}

describe("the form is generated from the lane", () => {
  test("GET /api/lane describes the episode fields and both events", async () => {
    const lane = await (await fetch(`${base}/api/lane`)).json();
    expect(lane.conventionsVersion).toBe(4);
    expect(lane.context.map((f: { key: string }) => f.key)).toContain("itemGuid");
    expect(lane.events.map((e: { id: string }) => e.id)).toEqual(["article", "note"]);
  });

  test("GET /api/feed hands over the real podcast guid", async () => {
    const feed = await (await fetch(`${base}/api/feed`)).json();
    expect(feed.podcastGuid).toBe(context.podcastGuid);
    expect(feed.episodes[0].guid).toBe(context.itemGuid);
    // The picture is fetched with the episode, so the form can fill the note's field when it is
    // picked — the page never goes looking for artwork itself.
    expect(feed.episodes[0].image).toBe("https://assets.example/ep20-cover.jpg");
  });

  test("GET / serves the page", async () => {
    const res = await fetch(base + "/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Save draft");
  });
});

describe("bundles persist", () => {
  test("POST saves the whole bundle and reloads it intact", async () => {
    const res = await post({ bundle });
    expect(res.status).toBe(201);
    const saved = await res.json();
    expect(saved.preview.map((p: { id: string }) => p.id)).toEqual(["article", "note"]);

    const reloaded = await (await fetch(`${base}/api/drafts/${saved.draft.id}`)).json();
    // The identity rides along with the bundle, so reopening a draft cannot quietly offer to
    // publish it as whoever is selected at that moment.
    expect(reloaded.draft.fields).toEqual({ ...bundle, identity: "test" });
    expect(reloaded.draft.conventions).toBe(4);
  });

  test("the same id updates rather than duplicating", async () => {
    const first = await (await post({ bundle })).json();
    const changed = {
      ...bundle,
      events: { ...bundle.events, note: { enabled: true, attach: false, fields: { body: "changed" } } },
    };
    const second = await (await post({ id: first.draft.id, bundle: changed })).json();
    expect(second.draft.id).toBe(first.draft.id);
    expect(second.draft.fields.events.note.attach).toBe(false);

    const list = await (await fetch(`${base}/api/drafts`)).json();
    expect(list.drafts.filter((d: { id: string }) => d.id === first.draft.id).length).toBe(1);
  });

  test("preview renders each event in English", async () => {
    const res = await fetch(`${base}/api/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
      body: JSON.stringify({ bundle }),
    });
    const body = await res.json();
    const note = body.events.find((e: { id: string }) => e.id === "note");
    expect(note.summary.join(" | ")).toContain(`your podcast ${context.podcastGuid}`);
  });

  test("DELETE removes it", async () => {
    const { draft } = await (await post({ bundle })).json();
    const del = await fetch(`${base}/api/drafts/${draft.id}`, {
      method: "DELETE",
      headers: { "x-rolling-papers-token": app.sessionToken },
    });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/api/drafts/${draft.id}`)).status).toBe(404);
  });
});

describe("invalid bundles are refused per event", () => {
  test("a missing episode id is refused", async () => {
    const res = await post({ bundle: { context: { ...context, itemGuid: "" }, events: bundle.events } });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.errors.some((e: { where: string }) => e.where === "itemGuid")).toBe(true);
  });

  test("a bad article body is attributed to the article", async () => {
    const res = await post({
      bundle: { context, events: { ...bundle.events, article: { enabled: true, attach: true, fields: { title: "t", body: "" } } } },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.errors.some((e: { where: string; event?: string }) => e.where === "body" && e.event === "article")).toBe(true);
  });

  test("a refused bundle is not stored", async () => {
    const before = (await (await fetch(`${base}/api/drafts`)).json()).drafts.length;
    await post({ bundle: { context: { ...context, audioUrl: "not-a-url" }, events: bundle.events } });
    const after = (await (await fetch(`${base}/api/drafts`)).json()).drafts.length;
    expect(after).toBe(before);
  });

  test("garbage is a 400, not a crash", async () => {
    const res = await fetch(`${base}/api/drafts`, {
      method: "POST",
      headers: { "x-rolling-papers-token": app.sessionToken },
      body: "not json",
    });
    expect(res.status).toBe(400);
  });
});

describe("it cannot be driven by another page", () => {
  test("a mutating request without the session token is refused", async () => {
    const res = await fetch(`${base}/api/drafts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bundle }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("missing_token");
  });

  test("a request carrying someone else's Origin is refused", async () => {
    const res = await fetch(`${base}/api/drafts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-rolling-papers-token": app.sessionToken,
        origin: "https://evil.example",
      },
      body: JSON.stringify({ bundle }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("bad_origin");
  });

  test("the page carries a token that is not in the HTML of any other origin", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).not.toContain("__SESSION_TOKEN__");
    expect(html).toContain(app.sessionToken);
  });
});

describe("pairing endpoint guards", () => {
  test("an account name that is not a safe folder name is refused without spawning amy", async () => {
    const res = await fetch(`${base}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
      body: JSON.stringify({ account: "../../etc", seconds: 5 }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_account");
  });

  test("GET /api/pair is idle when nothing is happening", async () => {
    const state = await (await fetch(`${base}/api/pair`)).json();
    expect(state.status).toBe("idle");
  });
});

describe("forgetting an identity", () => {
  // Removing a signer from this app is not revoking anything: the key and the connection live in
  // the signer. It only stops the app offering to publish as it — and stops silently falling back
  // to it when a request names no identity.
  test("a draft remembers the identity it was written for", async () => {
    const res = await post({ lane: "podcast-episode", bundle, identity: "test" });
    const payload = await res.json();
    expect(payload.draft.fields.identity).toBe("test");
  });

  test("removing one takes it out of the list, and publishing then has nobody to publish as", async () => {
    const res = await fetch(`${base}/api/identities/test`, {
      method: "DELETE",
      headers: { "x-rolling-papers-token": app.sessionToken },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).removed.npub).toBe("npub1test");

    const list = await (await fetch(`${base}/api/identities`)).json();
    expect(list.identities).toEqual([]);

    const publish = await post({ lane: "podcast-episode", bundle });
    expect(publish.status).toBe(409);
  });

  test("removing one that is not there is a 404, not a silent success", async () => {
    const res = await fetch(`${base}/api/identities/nope`, {
      method: "DELETE",
      headers: { "x-rolling-papers-token": app.sessionToken },
    });
    expect(res.status).toBe(404);
  });

  test("without the session token it is refused", async () => {
    const res = await fetch(`${base}/api/identities/test`, { method: "DELETE" });
    expect(res.status).toBe(403);
  });
});

describe("removing an identity puts its key out of reach", () => {
  // A bunker account holds only a transport key, minted at pairing: it is what makes the
  // signer's grant usable, so it has to go with the identity. A locally-held key is the opposite
  // — the account *is* the key, so removing it would destroy the only copy.
  async function removeWith(signer: string) {
    const calls: string[][] = [];
    const runner: Runner = async (opts) => {
      calls.push(opts.argv);
      if (opts.argv[0] === "status") {
        return { code: 0, stdout: "", stderr: "", json: { accounts: [{ name: "acct", signer, key_storage: "ncryptsec" }] } };
      }
      return { code: 0, stdout: "", stderr: "", json: null };
    };
    const instance = createApp({
      dbPath: join(dir, `remove-${signer}.db`),
      port: 0,
      runner,
      identities: [{ id: "x", name: "X", npub: "npub1x", account: "acct" }],
    });
    try {
      const res = await fetch(`${instance.server.url.origin}/api/identities/x`, {
        method: "DELETE",
        headers: { "x-rolling-papers-token": instance.sessionToken },
      });
      return { payload: await res.json(), calls };
    } finally {
      instance.close();
    }
  }

  test("a bunker account is logged off, key and all", async () => {
    const { payload, calls } = await removeWith("bunker");
    expect(payload.keyDeleted).toBe(true);
    expect(calls.some((argv) => argv[0] === "logoff" && argv.includes("--yes"))).toBe(true);
  });

  test("a locally-held key is left alone, and the answer says so", async () => {
    const { payload, calls } = await removeWith("local");
    expect(payload.keyDeleted).toBe(false);
    expect(payload.note).toContain("holds its own key");
    expect(calls.some((argv) => argv[0] === "logoff")).toBe(false);
  });
});

describe("renaming an identity", () => {
  // The label is ours and the key is not. A rename must change the name and nothing else: the id
  // is what a draft records and what a publish is filed under, so a relabelled identity can never
  // become one press away from publishing a saved draft as a different key.
  async function withTwoKeys() {
    const instance = createApp({
      dbPath: join(dir, "rename.db"),
      port: 0,
      runner: decoder,
      identities: [
        { id: "l", name: "Logues", npub: "npub1l", account: "fixture-l" },
        { id: "w", name: "Hot Wax Club", npub: "npub1w", account: "fixture-w" },
      ],
    });
    const origin = instance.server.url.origin;
    const call = (path: string, body?: unknown) =>
      fetch(`${origin}/api/identities/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": instance.sessionToken },
        body: JSON.stringify(body ?? {}),
      });
    const list = async () => (await (await fetch(`${origin}/api/identities`)).json()).identities;
    return { instance, call, list };
  }

  test("changes the label, keeps the id, and the list reads it back", async () => {
    const { instance, call, list } = await withTwoKeys();
    try {
      const res = await call("w/name", { name: "Hot Wax Club (show)" });
      expect(res.status).toBe(200);
      const payload = await res.json();
      expect(payload.identity.id).toBe("w");
      expect(payload.identity.name).toBe("Hot Wax Club (show)");
      expect(payload.identity.npub).toBe("npub1w");

      const found = (await list()).find((i: { id: string }) => i.id === "w");
      expect(found.name).toBe("Hot Wax Club (show)");
      expect(found.id).toBe("w");
      expect(found.npub).toBe("npub1w");
    } finally {
      instance.close();
    }
  });

  test("a blank name is refused and the old one stands", async () => {
    const { instance, call, list } = await withTwoKeys();
    try {
      expect((await call("w/name", { name: "   " })).status).toBe(400);
      expect((await list()).find((i: { id: string }) => i.id === "w").name).toBe("Hot Wax Club");
    } finally {
      instance.close();
    }
  });

  test("a name another key already has is refused, in any case", async () => {
    const { instance, call } = await withTwoKeys();
    try {
      const res = await call("w/name", { name: "logues" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("name_taken");
    } finally {
      instance.close();
    }
  });

  test("an identity that is not there is a 404", async () => {
    const { instance, call } = await withTwoKeys();
    try {
      expect((await call("nope/name", { name: "X" })).status).toBe(404);
    } finally {
      instance.close();
    }
  });

  test("without the session token it is refused", async () => {
    const { instance } = await withTwoKeys();
    try {
      const res = await fetch(`${instance.server.url.origin}/api/identities/w/name`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "X" }),
      });
      expect(res.status).toBe(403);
    } finally {
      instance.close();
    }
  });
});

describe("a stale page cannot run against a new process", () => {
  test("the page and index.html are no-store, so a reload cannot reuse an old document", async () => {
    for (const path of ["/", "/index.html"]) {
      const res = await fetch(base + path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    // Static assets are not the document and keep their own behaviour.
    const css = await fetch(base + "/theme.css");
    expect(css.headers.get("content-type")).toContain("text/css");
  });

  test("a write with an old session token answers JSON that says the page is old, never HTML", async () => {
    const res = await fetch(`${base}/api/drafts`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rolling-papers-token": "token-from-an-older-run" },
      body: JSON.stringify({ bundle }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain("application/json");
    const payload = await res.json();
    expect(payload.error).toBe("missing_token");
    expect(payload.errors?.[0]?.message).toMatch(/reload/i);
  });

  test("a handler that throws answers JSON, not Bun's HTML error page", async () => {
    const crashOnSign: Runner = async (opts) => {
      if (opts.argv[0] === "decode") return { code: 0, stdout: "", stderr: "", json: { type: "npub", pubkey: HEX } };
      if (opts.argv[0] === "event") throw new Error("signer exploded");
      return { code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } };
    };
    const app3 = createApp({
      dbPath: join(dir, "crash.db"),
      port: 0,
      runner: crashOnSign,
      identities: [{ id: "t", name: "T", npub: "npub1t", account: "fixture-test" }],
      feed: null,
    });
    try {
      const origin = app3.server.url.origin;
      const saved = await fetch(`${origin}/api/drafts`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app3.sessionToken },
        body: JSON.stringify({ bundle }),
      });
      const { draft } = await saved.json();

      const res = await fetch(`${origin}/api/drafts/${draft.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app3.sessionToken },
        body: JSON.stringify({ confirm: true }),
      });
      expect(res.status).toBe(500);
      expect(res.headers.get("content-type")).toContain("application/json");
      const text = await res.text();
      expect(text.startsWith("<!doctype")).toBe(false);
      const payload = JSON.parse(text);
      expect(payload.error).toBe("internal_error");
    } finally {
      app3.close();
    }
  });

  test("the preview returns both compose-screen warnings before the signer is asked for anything", async () => {
    const app3 = createApp({
      dbPath: join(dir, "warnpreview.db"),
      port: 0,
      runner: decoder,
      identities: [{ id: "t", name: "T", npub: "npub1t", account: "fixture-test" }],
      feed: null,
    });
    try {
      const origin = app3.server.url.origin;
      const link = encodeNaddr({ d: "my-key", author: HEX, kind: 30023 });
      const res = await fetch(`${origin}/api/preview`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rolling-papers-token": app3.sessionToken },
        body: JSON.stringify({
          lane: "podcast-episode",
          bundle: {
            context: {},
            events: {
              article: {
                enabled: true,
                attach: false,
                fields: {
                  title: "Detroit Starter Pack",
                  body: "Notes.",
                  image: "https://assets.example/cover.jpg",
                },
              },
              note: {
                enabled: true,
                attach: false,
                reference: true,
                fields: { body: `The long read: nostr:${link}`, image: "https://assets.example/cover.jpg" },
              },
            },
          },
        }),
      });
      const payload = await res.json();
      expect(payload.ok).toBe(true);
      expect(payload.warnings.some((w: { where: string; event?: string }) => w.where === "revisionKey" && w.event === "article")).toBe(true);
      expect(payload.warnings.some((w: { where: string; event?: string }) => w.where === "image" && w.event === "note")).toBe(true);
    } finally {
      app3.close();
    }
  });
});
