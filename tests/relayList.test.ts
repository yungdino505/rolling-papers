// The relay list as a setting: what the form sends, what reaches the signer, and what gets recorded.
//
// The runner is injected, so nothing here signs or publishes for real.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import type { AmyResult } from "../src/amyRunner";
import { signEvent, type Runner } from "../src/publish";
import { clearRelayCache } from "../src/relays";
import { clearPubkeyCache } from "../src/identity";
import { normaliseRelayUrl, relayListTags, saveRelayList, validateRelayEntries } from "../src/relayList";
import { addressOf, podcastEpisode } from "../src/lane";
import { specEventId } from "../src/verify";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";
const dir = mkdtempSync(join(tmpdir(), "rolling-papers-relays-"));
let app: ReturnType<typeof createApp>;
let base = "";
let calls: string[] = [];
let signedTags: string[][][] = [];
let signedKinds: number[] = [];

/** The list the fake relays are holding, so a fresh read can answer differently from the cache. */
let held10002: string[][] = [["r", "wss://nos.lol/"]];

function runner(publishResult: unknown = { published_to: ["wss://relay.primal.net/"], rejected_by: [] }): Runner {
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
        json: { count: 1, events: [{ id: "1".repeat(64), created_at: 1796778000, kind: 10002, tags: held10002 }] },
      };
    }
    if (verb === "event") {
      const tags = JSON.parse(opts.argv[opts.argv.indexOf("--tags") + 1]!) as string[][];
      const kind = Number(opts.argv[opts.argv.indexOf("--kind") + 1]);
      const content = opts.argv[opts.argv.indexOf("--content") + 1] ?? "";
      signedTags.push(tags);
      signedKinds.push(kind);
      const partial = { pubkey: HEX, created_at: 1796778000, kind, tags, content };
      return { code: 0, stdout: "", stderr: "", json: { event: { id: specEventId(partial), ...partial }, published: false } };
    }
    return { code: 0, stdout: "", stderr: "", json: publishResult };
  };
}

function post(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
    body: JSON.stringify(body),
  };
}

beforeAll(() => {
  clearRelayCache();
  clearPubkeyCache();
  app = createApp({
    dbPath: join(dir, "test.db"),
    port: 0,
    account: "fixture-test",
    feed: null,
    runner: runner(),
    identities: [{ id: "test", name: "Test key", npub: "npub1test", account: "fixture-test" }],
  });
  base = app.server.url.origin;
});

beforeEach(() => {
  calls = [];
  signedTags = [];
  signedKinds = [];
  clearRelayCache();
});

afterAll(() => {
  app.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows keeps the WAL files briefly */
  }
});

describe("relay addresses", () => {
  test("a bare host gets wss, and a trailing slash is not a different relay", () => {
    expect(normaliseRelayUrl("nos.lol")).toBe("wss://nos.lol");
    expect(normaliseRelayUrl("wss://nos.lol/")).toBe("wss://nos.lol");
    expect(normaliseRelayUrl("  wss://NOS.lol  ")).toBe("wss://nos.lol");
    expect(normaliseRelayUrl("ws://localhost:7777")).toBe("ws://localhost:7777");
  });

  test("anything that is not a relay address is refused", () => {
    expect(normaliseRelayUrl("")).toBeNull();
    expect(normaliseRelayUrl("https://example.com")).toBeNull();
    expect(normaliseRelayUrl("wss://")).toBeNull();
    expect(normaliseRelayUrl("not a relay")).toBeNull();
  });
});

describe("the tags written", () => {
  test("unmarked means read and write, and a ticked-both relay gets no marker", () => {
    expect(relayListTags([{ url: "wss://nos.lol", read: true, write: true }])).toEqual([["r", "wss://nos.lol"]]);
    expect(relayListTags([{ url: "wss://nos.lol", read: true, write: false }])).toEqual([["r", "wss://nos.lol", "read"]]);
    expect(relayListTags([{ url: "wss://nos.lol", read: false, write: true }])).toEqual([["r", "wss://nos.lol", "write"]]);
    expect(relayListTags([{ url: "wss://nos.lol", read: false, write: false }])).toEqual([]);
  });
});

describe("what the form is allowed to send", () => {
  test("the same relay twice is one relay, with both ticks kept", () => {
    const out = validateRelayEntries([
      { url: "wss://nos.lol/", read: true, write: false },
      { url: "nos.lol", read: false, write: true },
    ]);
    expect(out.ok).toBe(true);
    expect(out.entries).toEqual([{ url: "wss://nos.lol", read: true, write: true }]);
  });

  test("a list with no write relay is refused — it would leave nothing a post could call home", () => {
    const out = validateRelayEntries([{ url: "wss://nos.lol", read: true, write: false }]);
    expect(out.ok).toBe(false);
    expect(out.errors.some((e) => /at least one relay has to be write/.test(e.message))).toBe(true);
  });

  test("a relay with neither tick is simply not in the list", () => {
    const out = validateRelayEntries([
      { url: "wss://nos.lol", read: true, write: true },
      { url: "wss://unticked.example", read: false, write: false },
    ]);
    expect(out.entries.map((e) => e.url)).toEqual(["wss://nos.lol"]);
  });

  test("a bad address is named, not silently dropped", () => {
    const out = validateRelayEntries([{ url: "https://example.com", read: true, write: true }]);
    expect(out.ok).toBe(false);
    expect(out.errors[0]?.message).toContain("is not a relay address");
  });
});

describe("saving the list", () => {
  test("signs a 10002 with no content and publishes it where it was told", async () => {
    const seen: Array<{ argv: string[]; stdin?: string }> = [];
    const spy = runner();
    const out = await saveRelayList(
      {
        entries: [{ url: "wss://nos.lol", read: true, write: true }],
        account: "fixture-test",
        pubkeyHex: HEX,
        targets: ["wss://nos.lol", "wss://relay.primal.net"],
      },
      async (opts) => {
        seen.push({ argv: opts.argv, stdin: opts.stdin });
        return spy(opts);
      },
    );
    expect(out.ok).toBe(true);
    expect(signedKinds).toEqual([10002]);
    expect(signedTags[0]).toEqual([["r", "wss://nos.lol"]]);
    const publishCall = seen.find((c) => c.argv[0] === "publish");
    expect(publishCall?.argv[publishCall.argv.indexOf("--relay") + 1]).toBe("wss://nos.lol,wss://relay.primal.net");
  });
});

describe("the relay list endpoint", () => {
  test("reads the current list with its markers", async () => {
    held10002 = [["r", "wss://nos.lol/"], ["r", "wss://purplepag.es/", "read"]];
    const body = await (await fetch(`${base}/api/relay-list?fresh=1`)).json();
    expect(body.ok).toBe(true);
    expect(body.relays).toEqual([
      { url: "wss://nos.lol/", read: true, write: true },
      { url: "wss://purplepag.es/", read: true, write: false },
    ]);
    expect(body.unknown).toBe(false);
  });

  test("an unconfirmed save is refused and nothing is signed", async () => {
    const res = await fetch(`${base}/api/relay-list`, post({ relays: [{ url: "wss://nos.lol", read: true, write: true }] }));
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("a list with no write relay never reaches the signer", async () => {
    const res = await fetch(
      `${base}/api/relay-list`,
      post({ confirm: true, relays: [{ url: "wss://nos.lol", read: true, write: false }] }),
    );
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("a save publishes, records it under the settings id, and shows up in the record", async () => {
    // The list being replaced lived somewhere else, so the new one has to be sent there too.
    held10002 = [["r", "wss://old.example/"]];
    const res = await fetch(
      `${base}/api/relay-list`,
      post({ confirm: true, relays: [{ url: "wss://nos.lol", read: true, write: true }] }),
    );
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.published_to).toContain("wss://relay.primal.net/");

    // Where it went: the new write relay, plus wherever the old list lived, once each.
    expect(body.targets).toEqual(["wss://nos.lol", "wss://old.example"]);

    const { publishes } = await (await fetch(`${base}/api/publishes`)).json();
    const list = publishes.find((p: { kind: number }) => p.kind === 10002);
    expect(list.draft_id).toBe("@identity");
    expect(list.npub).toBe("npub1test");
  });
});

describe("a relay list lookup that did not finish", () => {
  test("is a failed answer with a reason, not \"no list yet\"", async () => {
    const dying: Runner = async (opts) => {
      if (opts.argv[0] === "fetch") return { code: 124, stdout: "", stderr: "", json: { error: "timeout" } };
      return { code: 0, stdout: "", stderr: "", json: null };
    };
    const app2 = createApp({
      dbPath: join(dir, "lookup-fails.db"),
      port: 0,
      runner: dying,
      identities: [{ id: "t", name: "T", npub: "npub1t", account: "fixture-test" }],
    });
    try {
      const origin = app2.server.url.origin;
      const res = await fetch(`${origin}/api/relay-list`);
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.reason).toBe("timeout");
      expect(body.errors[0].message).toContain("could not read your relay list");
      expect(body.unknown).toBeUndefined();
    } finally {
      app2.close();
    }
  });
});

describe("the runner the real app does not inject", () => {
  test("saveRelayList takes a default runner, so production cannot call the publish step with undefined", () => {
    // Production calls saveRelayList(opts) with no second argument. A required parameter here
    // meant signing quietly used signRawEvent's own default while the publish step threw
    // "runner is not a function" on every real save — invisible to this file, because every
    // test above injects a runner. A defaulted parameter is not counted in Function.length,
    // so 1 is the production-safe shape.
    expect(saveRelayList.length).toBe(1);
  });
});
