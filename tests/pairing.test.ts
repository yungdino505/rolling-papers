// The one line the signer shows before someone approves a connection.

import { describe, expect, test } from "bun:test";
import { signerPromptName, withExpiry } from "../src/pairing";

describe("the signer's prompt", () => {
  test("names the client and the account, so both can be checked at once", () => {
    expect(signerPromptName("pod tester")).toBe("Rolling Papers · pod tester");
  });

  test("an account that is just the app's own name is not repeated back at the person", () => {
    expect(signerPromptName("Rolling Papers")).toBe("Rolling Papers");
    expect(signerPromptName("rolling-papers")).toBe("Rolling Papers");
  });

  test("an empty label leaves the client named, not a dangling separator", () => {
    expect(signerPromptName("")).toBe("Rolling Papers");
    expect(signerPromptName("   ")).toBe("Rolling Papers");
  });

  test("quotes in the label are dropped, because the prompt is itself a sentence", () => {
    expect(signerPromptName('the "big" show')).toBe("Rolling Papers · the big show");
    expect(signerPromptName("show\u201cname\u201d")).toBe("Rolling Papers · showname");
  });

  test("a long label is cut, because a signer truncates the end and the account is the end", () => {
    const name = signerPromptName("a".repeat(80));
    expect(name).toBe(`Rolling Papers · ${"a".repeat(47)}`);
    expect(name.length).toBeLessThanOrEqual(64);
  });

  test("runs of whitespace collapse to one space", () => {
    expect(signerPromptName("  pod   tester \t")).toBe("Rolling Papers · pod tester");
  });
});

describe("an offer that outlived its window", () => {
  // The compose screen reopens the pairing panel while a pairing is "waiting", so a state that
  // never stops waiting puts a dead QR back on screen every time the page loads.
  const waiting = (expiresAt: number) => ({
    status: "waiting" as const,
    account: "default",
    uri: "nostrconnect://example",
    startedAt: expiresAt - 300_000,
    expiresAt,
  });

  test("is still waiting inside its window", () => {
    const now = 1_000_000;
    const state = withExpiry(waiting(now + 1), now);
    expect(state.status).toBe("waiting");
    expect(state.uri).toBe("nostrconnect://example");
  });

  test("is a failure past it, with the offer withdrawn", () => {
    const now = 1_000_000;
    const state = withExpiry(waiting(now - 1), now);
    expect(state.status).toBe("failed");
    expect(state.uri).toBeUndefined();
    expect(state.error).toContain("did not answer in time");
  });

  test("a paired or failed state is left exactly as it is", () => {
    const paired = { status: "paired" as const, account: "default", npub: "npub1x", expiresAt: 1 };
    expect(withExpiry(paired, 2_000_000)).toBe(paired);
  });
});
