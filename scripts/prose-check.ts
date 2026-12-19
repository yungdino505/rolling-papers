/**
 * The files in this repository whose text a reader meets, rather than a compiler.
 *
 * Called from `scripts/hooks/pre-push`, which is the one place every push passes through. The point
 * is not to refuse anything: prose cannot be checked by a machine, because the question it answers
 * is whether the sentence that landed is the sentence the owner wrote. What a machine can do is say
 * that the moment has arrived, while the push is still the author's to stop.
 *
 * Read-only, and it never fails a push. A style rule enforced by refusing work gets worked around
 * with `--no-verify`, and this hook says outright not to use that flag.
 */
const PROSE: RegExp[] = [
  /^README\.md$/,
  /^docs\/[^/]+\.md$/,
  /^packaging\/[^/]+\.txt$/,
];

/** Paths from `git diff --name-only` that count as prose, sorted, deduplicated. */
export function proseFiles(paths: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of paths) {
    const path = raw.trim();
    if (path && PROSE.some((pattern) => pattern.test(path))) seen.add(path);
  }
  return [...seen].sort();
}

/** The line a push prints, or nothing when the range carries no prose. */
export function proseNotice(paths: string[]): string {
  const files = proseFiles(paths);
  if (!files.length) return "";
  return [
    "pre-push: this push changes prose that a reader meets:",
    ...files.map((file) => `  ${file}`),
    "          Before it becomes public, diff that text against the wording it came from. If the",
    "          wording is the owner's, say so in the commit body: \"your wording, unchanged\", or",
    "          what changed and why. The rule, and the two drifts it exists for: the workspace guide",
    "          GUIDES/WORDING_FIDELITY.md.",
  ].join("\n");
}

if (import.meta.main) {
  const range = process.argv[2];
  if (!range) {
    console.error("usage: bun scripts/prose-check.ts <git range>");
    process.exit(0);
  }
  // Never a failure: the hook prints this and the push continues. Exit codes here would turn a
  // reminder into a gate, and a gate on prose is the wrong trade at this repository's size.
  try {
    const diff = Bun.spawnSync({ cmd: ["git", "diff", "--name-only", range], stdout: "pipe" });
    const out = new TextDecoder().decode(diff.stdout as Uint8Array);
    const notice = proseNotice(out.split("\n"));
    if (notice) console.error(notice);
  } catch {
    // A range git cannot resolve is not this script's problem to report; the push has its own.
  }
  process.exit(0);
}
