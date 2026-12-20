// Relay lists come from the pubkey, not from us.

import { afterEach, beforeEach, describe, expect, test, setSystemTime } from "bun:test";
import { clearRelayCache, relayLookupProblem, relaysFor, resolveRelays } from "../src/relays";
import type { Runner } from "../src/publish";
import type { AmyResult } from "../src/amyRunner";

beforeEach(() => clearRelayCache());
afterEach(() => {
  clearRelayCache();
  setSystemTime();
});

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
    expect(list.reason).toBe("no-list");
    expect(resolveRelays(list, ["wss://fallback.example/"])).toEqual(["wss://fallback.example/"]);
  });

  test("a failed fetch is unreachable rather than no list, and still falls back", async () => {
    const list = await relaysFor(NPUB, runnerWith([], 1));
    expect(list.unknown).toBe(true);
    expect(list.reason).toBe("unreachable");
  });

  test("no JSON on a zero exit is also unreachable, not an empty answer", async () => {
    const silent: Runner = async () => ({ code: 0, stdout: "", stderr: "", json: null });
    expect((await relaysFor(NPUB, silent)).reason).toBe("unreachable");
  });

  test("a timeout is its own reason, not the same as no list", async () => {
    const timeout: Runner = async () => ({ code: 124, stdout: "", stderr: "", json: { error: "timeout" } });
    expect((await relaysFor(NPUB, timeout)).reason).toBe("timeout");
  });

  test("a runner that cannot start says amy is missing instead of throwing", async () => {
    const missing: Runner = async () => {
      throw new Error("amy is not installed");
    };
    const list = await relaysFor(NPUB, missing);
    expect(list.unknown).toBe(true);
    expect(list.reason).toBe("no-amy");
  });

  test("a list that was read carries no failure reason", async () => {
    const list = await relaysFor(NPUB, runnerWith([["r", "wss://nos.lol/"]]));
    expect(list.unknown).toBe(false);
    expect(list.reason).toBeUndefined();
  });

  test("the lookup asks amy for a short timeout, the same way the profile lookup does", async () => {
    const seen: string[][] = [];
    const runner: Runner = async (opts) => {
      seen.push(opts.argv);
      return { code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } };
    };
    await relaysFor(NPUB, runner);
    expect(seen[0]).toEqual(["fetch", "--kind", "10002", "--author", NPUB, "--limit", "1", "--timeout", "5"]);
  });

  test("resolveRelays prefers the pubkey's own list", async () => {
    const list = await relaysFor(NPUB, runnerWith([["r", "wss://nos.lol/"]]));
    expect(resolveRelays(list, ["wss://fallback.example/"])).toEqual(["wss://nos.lol/"]);
  });
});

describe("how long an answer is kept", () => {
  test("a no-list answer stays cached for ten minutes", async () => {
    let calls = 0;
    const runner: Runner = async () => {
      calls += 1;
      return { code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } };
    };
    const base = new Date("2026-12-20T02:00:00Z").getTime();
    setSystemTime(base);
    expect((await relaysFor(NPUB, runner)).reason).toBe("no-list");
    setSystemTime(base + 5 * 60 * 1000);
    expect((await relaysFor(NPUB, runner)).reason).toBe("no-list");
    expect(calls).toBe(1);
    setSystemTime(base + 10 * 60 * 1000 + 1);
    await relaysFor(NPUB, runner);
    expect(calls).toBe(2);
  });

  test("a failure is retried after half a minute instead of sticking for the full cache", async () => {
    let calls = 0;
    const runner: Runner = async () => {
      calls += 1;
      if (calls === 1) return { code: 124, stdout: "", stderr: "", json: { error: "timeout" } };
      return {
        code: 0,
        stdout: "",
        stderr: "",
        json: { count: 1, events: [{ id: "x", created_at: 1, kind: 10002, tags: [["r", "wss://relay.example/"]] }] },
      };
    };
    const base = new Date("2026-12-20T02:00:00Z").getTime();
    setSystemTime(base);
    expect((await relaysFor(NPUB, runner)).reason).toBe("timeout");
    setSystemTime(base + 10 * 1000);
    expect((await relaysFor(NPUB, runner)).reason).toBe("timeout");
    expect(calls).toBe(1);
    setSystemTime(base + 31 * 1000);
    const fresh = await relaysFor(NPUB, runner);
    expect(fresh.unknown).toBe(false);
    expect(calls).toBe(2);
    // Once it is a real answer, it is kept for the full ten minutes again.
    setSystemTime(base + 31 * 1000 + 5 * 60 * 1000);
    await relaysFor(NPUB, runner);
    expect(calls).toBe(2);
  });
});

describe("what a failed lookup is called", () => {
  test("no-list has no problem sentence; the three failures do", () => {
    expect(relayLookupProblem("no-list")).toBeNull();
    for (const reason of ["no-amy", "timeout", "unreachable"] as const) {
      expect(relayLookupProblem(reason)).toContain("could not read your relay list");
    }
  });
});

describe("which relays the lookup asks", () => {
  test("the configured set goes out as --relay, so amy's own defaults are never asked", async () => {
    const seen: string[][] = [];
    const runner: Runner = async (opts) => {
      seen.push(opts.argv);
      return { code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } };
    };
    await relaysFor(NPUB, runner, { relays: ["wss://relay.primal.net/", "wss://relay.damus.io/"] });
    expect(seen[0]).toEqual([
      "fetch", "--kind", "10002", "--author", NPUB, "--limit", "1", "--timeout", "5",
      "--relay", "wss://relay.primal.net/,wss://relay.damus.io/",
    ]);
  });

  test("a different configured set is a different question, not a cache hit", async () => {
    let calls = 0;
    const runner: Runner = async () => {
      calls += 1;
      return { code: 0, stdout: "", stderr: "", json: { count: 0, events: [] } };
    };
    await relaysFor(NPUB, runner, { relays: ["wss://one.example/"] });
    await relaysFor(NPUB, runner, { relays: ["wss://two.example/"] });
    await relaysFor(NPUB, runner, { relays: ["wss://one.example/"] });
    expect(calls).toBe(2);
  });
});

describe("an empty answer from relays that failed along the way", () => {
  const emptyWithErrors = (relay_errors: unknown, code = 0): Runner => async () => ({
    code,
    stdout: "",
    stderr: "",
    json: code === 0 ? { count: 0, events: [], relay_errors } : { error: "no_relay_served", relay_errors },
  });

  test("every queried relay timing out is a timeout, never 'this key has no list'", async () => {
    const runner = emptyWithErrors({
      "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" },
      "wss://nostr.mom/": { reason: "timeout", message: "no EOSE within --timeout" },
    });
    const list = await relaysFor(NPUB, runner);
    expect(list.unknown).toBe(true);
    expect(list.reason).toBe("timeout");
  });

  test("a mixture that is not all timeouts is unreachable", async () => {
    const runner = emptyWithErrors({
      "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" },
      "wss://other.example/": { reason: "closed", message: "connection refused" },
    });
    expect((await relaysFor(NPUB, runner)).reason).toBe("unreachable");
  });

  test("a non-zero exit whose relays all timed out is still a timeout", async () => {
    const runner = emptyWithErrors({ "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" } }, 1);
    expect((await relaysFor(NPUB, runner)).reason).toBe("timeout");
  });

  test("a clean empty answer still means the key has no list", async () => {
    expect((await relaysFor(NPUB, emptyWithErrors({}))).reason).toBe("no-list");
  });

  test("a list that arrived alongside another relay's failure is a list, with no reason", async () => {
    const runner: Runner = async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      json: {
        count: 1,
        events: [{ id: "x", created_at: 1, kind: 10002, tags: [["r", "wss://relay.ditto.pub"]] }],
        relay_errors: { "wss://nos.lol/": { reason: "timeout", message: "no EOSE within --timeout" } },
      },
    });
    const list = await relaysFor(NPUB, runner);
    expect(list.write).toEqual(["wss://relay.ditto.pub"]);
    expect(list.reason).toBeUndefined();
  });
});
