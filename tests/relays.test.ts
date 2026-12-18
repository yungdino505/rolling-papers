// Relay lists come from the pubkey, not from us.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearRelayCache, relaysFor, resolveRelays } from "../src/relays";
import type { Runner } from "../src/publish";
import type { AmyResult } from "../src/amyRunner";

beforeEach(() => clearRelayCache());
afterEach(() => clearRelayCache());

function runnerWith(tags: string[][], code = 0): Runner {
  return async (): Promise<AmyResult> => ({
    code,
    stdout: "",
    stderr: "",
    json: code === 0 ? { count: 1, events: [{ id: "x", created_at: 1, kind: 10002, tags }] } : null,
  });
}

// A placeholder, not anybody's address: relaysFor hands this straight to the runner, which is
// mocked here, so nothing decodes it. No real npub belongs in a repo — see tests/privacy.test.ts.
const NPUB = "npub1fixture";

describe("relaysFor", () => {
  test("splits write from read-only, treating unmarked r tags as both", async () => {
    const list = await relaysFor(
      NPUB,
      runnerWith([
        ["r", "wss://nos.lol/"],
        ["r", "wss://relay.fountain.fm/"],
        ["r", "wss://purplepag.es/", "read"],
      ]),
    );
    expect(list.write).toEqual(["wss://nos.lol/", "wss://relay.fountain.fm/"]);
    expect(list.read).toEqual(["wss://purplepag.es/"]);
    expect(list.unknown).toBe(false);
  });

  test("an account with no NIP-65 list is unknown, not empty", async () => {
    const list = await relaysFor(NPUB, runnerWith([]));
    expect(list.unknown).toBe(true);
    expect(resolveRelays(list, ["wss://fallback.example/"])).toEqual(["wss://fallback.example/"]);
  });

  test("a failed fetch falls back rather than throwing", async () => {
    const list = await relaysFor(NPUB, runnerWith([], 1));
    expect(list.unknown).toBe(true);
  });

  test("resolveRelays prefers the pubkey's own list", async () => {
    const list = await relaysFor(NPUB, runnerWith([["r", "wss://nos.lol/"]]));
    expect(resolveRelays(list, ["wss://fallback.example/"])).toEqual(["wss://nos.lol/"]);
  });
});
