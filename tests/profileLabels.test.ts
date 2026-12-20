// The key a signer paired can outlive the label pairing gave it. When the first profile lookup
// asked the wrong relays, the key stayed "My account" even though a kind 0 with its name was
// sitting on the key's own relay. These are the endpoint-level rules for repairing that: the
// label is re-read with the app's configured relay set, a name that arrives is stored, and a
// label still unread says the reason from this read, not from the night it went wrong.
//
// The unread case runs first on purpose: the named case that follows exercises a key whose
// earlier read failed, which is exactly the state an install is in after one bad night.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { resetSettingsCache } from "../src/settings";
import type { Runner } from "../src/publish";
import type { AmyResult } from "../src/amyRunner";

const dir = mkdtempSync(join(tmpdir(), "rolling-papers-labels-"));
let app: ReturnType<typeof createApp>;
let base = "";
let fetches: string[][] = [];
let profileJson: unknown;

function result(json: unknown): AmyResult {
  return { code: 0, stdout: "", stderr: "", json };
}

const runner: Runner = async (opts): Promise<AmyResult> => {
  if (opts.argv[0] !== "fetch") return result(null);
  fetches.push(opts.argv);
  const kind = opts.argv[opts.argv.indexOf("--kind") + 1];
  if (kind === "0") return result(profileJson);
  // The identity's NIP-65 list: one write relay of its own, which the profile lookup should
  // offer to ask alongside the app's configured set.
  return result({ count: 1, events: [{ id: "x", created_at: 1, kind: 10002, tags: [["r", "wss://relay.primal.net/"]] }] });
};

const kindZeroCalls = () => fetches.filter((argv) => argv[argv.indexOf("--kind") + 1] === "0");

beforeAll(() => {
  process.env.ROLLING_PAPERS_DATA_DIR = dir;
  resetSettingsCache();
  app = createApp({
    dbPath: join(dir, "test.db"),
    port: 0,
    feed: null,
    runner,
    identities: [{ id: "show", name: "My account", npub: "npub1fixture", account: "fixture-test" }],
  });
  base = app.server.url.origin;
});

beforeEach(() => {
  fetches = [];
  profileJson = { count: 1, events: [{ content: JSON.stringify({ name: "Fixture Show" }) }] };
});

afterAll(() => {
  app.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows keeps the WAL files briefly */
  }
});

describe("a key still labelled My account", () => {
  test("a label that cannot be read keeps the fallback and says this read's reason", async () => {
    profileJson = {
      count: 0,
      events: [],
      relay_errors: { "wss://relay.primal.net/": { reason: "timeout", message: "no EOSE within --timeout" } },
    };
    const body = await (await fetch(`${base}/api/identities`)).json();
    expect(body.identities[0].name).toBe("My account");
    expect(body.identities[0].labelNote).toContain("timed out");
    expect(kindZeroCalls().length).toBe(1);
  });

  test("the next ask reads the name from kind 0 through the app's own relays, and keeps it", async () => {
    const first = await (await fetch(`${base}/api/identities`)).json();
    expect(first.identities[0].name).toBe("Fixture Show");
    expect(first.identities[0].label).toBe("Fixture Show");
    expect(first.identities[0].labelNote).toBeUndefined();

    const kindZero = kindZeroCalls()[0]!;
    expect(kindZero).toContain("--relay");
    const asked = kindZero[kindZero.indexOf("--relay") + 1]!;
    // The configured set and the key's own list, never amy's compiled-in defaults.
    expect(asked).toContain("wss://relay.primal.net/");
    expect(asked).toContain("wss://relay.damus.io/");
    expect(asked).not.toContain("nostr.mom");
    expect(asked).not.toContain("bitcoiner.social");

    // Once named, the key is not looked up again on every page load.
    const before = fetches.length;
    const second = await (await fetch(`${base}/api/identities`)).json();
    expect(second.identities[0].name).toBe("Fixture Show");
    expect(fetches.length).toBe(before);
  });
});
