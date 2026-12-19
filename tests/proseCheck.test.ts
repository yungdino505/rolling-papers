import { describe, expect, test } from "bun:test";
import { proseFiles, proseNotice } from "../scripts/prose-check.ts";

describe("prose a reader meets", () => {
  test("the three places a stranger reads text are prose", () => {
    expect(proseFiles(["README.md", "docs/DESIGN.md", "packaging/README-FIRST-linux.txt"])).toEqual([
      "README.md",
      "docs/DESIGN.md",
      "packaging/README-FIRST-linux.txt",
    ]);
  });

  test("code, tests and configuration are not", () => {
    const ignored = [
      "src/server.ts",
      "tests/privacy.test.ts",
      "scripts/hooks/pre-push",
      "package.json",
      "public/index.html",
      ".github/workflows/ci.yml",
    ];
    expect(proseFiles(ignored)).toEqual([]);
  });

  test("a README that is not the repository's own is not one of the three", () => {
    expect(proseFiles(["node_modules/left-pad/README.md", "vendor/amy/1.22.0/README.md"])).toEqual([]);
  });

  test("a doc one level deeper is not matched, because docs/ holds flat files", () => {
    expect(proseFiles(["docs/notes/2026-12-19.md"])).toEqual([]);
    expect(proseFiles(["docs/BUILD_LOG.md"])).toEqual(["docs/BUILD_LOG.md"]);
  });

  test("blank lines and duplicates from a real diff do not repeat a file", () => {
    expect(proseFiles(["", "README.md", "README.md", "  ", "docs/DESIGN.md"])).toEqual([
      "README.md",
      "docs/DESIGN.md",
    ]);
  });

  test("the notice names each file and asks for the diff", () => {
    const notice = proseNotice(["README.md", "src/server.ts"]);
    expect(notice).toContain("README.md");
    expect(notice).not.toContain("src/server.ts");
    expect(notice).toContain("diff that text against the wording it came from");
    expect(notice).toContain("your wording, unchanged");
    expect(notice).toContain("GUIDES/WORDING_FIDELITY.md");
  });

  test("a push with no prose prints nothing at all", () => {
    expect(proseNotice(["src/server.ts", "tests/server.test.ts"])).toBe("");
  });
});
