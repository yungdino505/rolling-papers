// The guard that exists because amy mangles non-ASCII on Windows.

import { describe, expect, test } from "bun:test";
import { checkEvent, describeCheck, nonAscii, specEventId } from "../src/verify";

const base = {
  pubkey: "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d",
  created_at: 1796778000,
  kind: 1,
  tags: [["i", "podcast:guid:29d75661-fc75-4897-bf1a-1f85008266fb"]],
  content: "New episode is up",
};

const valid = { id: specEventId(base), ...base };

describe("spec id", () => {
  test("an event built the right way passes", () => {
    const check = checkEvent(valid, base.content);
    expect(check.ok).toBe(true);
    expect(check.idMismatch).toBeUndefined();
  });

  test("a tampered content is caught by the id", () => {
    const tampered = { ...valid, content: "New episode is up!" };
    const check = checkEvent(tampered, "New episode is up!");
    expect(check.ok).toBe(false);
    expect(check.idMismatch).toBeDefined();
  });

  test("text that changed on the way to the signer is caught even when the id is valid", () => {
    // What actually happens: amy receives "—" as U+FFFD and signs that.
    const mangled = { ...base, content: "New episode is up � notes inside" };
    const signed = { id: specEventId(mangled), ...mangled };
    const check = checkEvent(signed, "New episode is up — notes inside");
    expect(check.ok).toBe(false);
    expect(check.contentChanged?.returned).toContain("�");
    expect(check.unsupported).toEqual(["—"]);
    expect(describeCheck(check)).toContain("non-ASCII");
  });
});

describe("nonAscii", () => {
  test("finds the offending characters, once each", () => {
    expect(nonAscii("a — b — c")).toEqual(["—"]);
    expect(nonAscii("plain ascii")).toEqual([]);
    expect(nonAscii("🎙 show")).toEqual(["🎙"]);
  });
});

// The only OS-specific line in the app.
import { javaBinary } from "../src/amyRunner";

describe("bundled runtime binary", () => {
  test("is java.exe on Windows and java elsewhere", () => {
    expect(javaBinary("win32")).toBe("java.exe");
    expect(javaBinary("darwin")).toBe("java");
    expect(javaBinary("linux")).toBe("java");
  });
});

import { resolveAmy } from "../src/paths";

describe("where amy comes from", () => {
  test("AMY_ROOT wins over everything", () => {
    const previous = process.env.AMY_ROOT;
    process.env.AMY_ROOT = "C:\somewhere\amy";
    try {
      expect(resolveAmy("1.22.0")).toEqual({ mode: "env", root: "C:\somewhere\amy" });
    } finally {
      if (previous === undefined) delete process.env.AMY_ROOT;
      else process.env.AMY_ROOT = previous;
    }
  });

  test("without it, we fall back to the bundled copy or PATH — never to a guess", () => {
    const previous = process.env.AMY_ROOT;
    delete process.env.AMY_ROOT;
    try {
      const source = resolveAmy("1.22.0");
      expect(["bundled", "path"]).toContain(source.mode);
    } finally {
      if (previous !== undefined) process.env.AMY_ROOT = previous;
    }
  });
});
