// Where this app keeps its things, on any OS, whether it was run from source or compiled.
//
// A compiled binary has no meaningful working directory (Bun resolves assets from a virtual
// root), so nothing here may depend on CWD.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** True when running as a `bun build --compile` executable. */
export function isCompiled(): boolean {
  return !process.execPath.toLowerCase().endsWith("bun.exe") && !process.execPath.toLowerCase().endsWith("/bun");
}

/** The folder the packaged app lives in (beside the executable), or the repo root in dev. */
export function appHome(): string {
  return isCompiled() ? dirname(process.execPath) : join(import.meta.dir, "..");
}

/**
 * Reads `ROLLING_PAPERS_*`, so a shell script or service file can point the app at another data
 * folder, database file or relay fallback without editing anything.
 */
export function env(suffix: string): string | undefined {
  return process.env[`ROLLING_PAPERS_${suffix}`];
}

const DATA_FOLDER = "rolling-papers";

function platformDataDir(folder: string): string {
  switch (process.platform) {
    case "win32":
      return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), folder);
    case "darwin":
      return join(homedir(), "Library", "Application Support", folder);
    default:
      return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), folder);
  }
}

/** Per-OS data directory: the SQLite file lives here, not in the install folder. */
export function dataDir(): string {
  return env("DATA_DIR") ?? platformDataDir(DATA_FOLDER);
}

export function databasePath(): string {
  return env("DB") ?? join(dataDir(), `${DATA_FOLDER}.db`);
}

/**
 * amy's root: an explicit AMY_ROOT, else `vendor/amy/<version>` beside the app (packaged) or in
 * the repo (source).
 */
export function amyRootFor(version: string): string {
  if (process.env.AMY_ROOT) return process.env.AMY_ROOT;
  return join(appHome(), "vendor", "amy", version);
}

export type AmySource =
  | { mode: "env"; root: string }
  | { mode: "bundled"; root: string }
  | { mode: "path"; binary: string };

/**
 * Where amy comes from, in order: an explicit AMY_ROOT, a copy beside the app, then whatever
 * is on PATH (a distro package or a Homebrew install).
 *
 * The order matters for a reason that is about trust, not convenience: if someone installed
 * amy themselves, we use *their* copy rather than asking them to trust the one we shipped.
 */
export function resolveAmy(version: string): AmySource {
  if (process.env.AMY_ROOT) return { mode: "env", root: process.env.AMY_ROOT };

  const bundled = join(appHome(), "vendor", "amy", version);
  if (existsSync(join(bundled, "lib"))) return { mode: "bundled", root: bundled };

  const onPath = Bun.which("amy");
  if (onPath) return { mode: "path", binary: onPath };

  // Distro packages do not always leave a symlink on PATH (Debian's amy .deb unpacks to /opt).
  for (const candidate of [
    "/opt/amy/bin/amy",
    "/usr/lib/amy/bin/amy",
    "/usr/share/amy/bin/amy",
    "/usr/local/opt/amy/bin/amy",
    "/opt/homebrew/bin/amy",
  ]) {
    if (existsSync(candidate)) return { mode: "path", binary: candidate };
  }

  return { mode: "bundled", root: bundled }; // missing; the runner reports it clearly
}

export interface AmyStatus {
  mode: "env" | "bundled" | "path";
  location: string;
  /** False when the configured source does not exist — usually "amy is not installed". */
  present: boolean;
}

/** What amy we would use, and whether it is actually there. Never throws. */
export function amyStatus(version: string): AmyStatus {
  const source = resolveAmy(version);
  const location = source.mode === "path" ? source.binary : source.root;
  const present =
    source.mode === "path" ? existsSync(source.binary) : existsSync(join(source.root, "lib"));
  return { mode: source.mode, location, present };
}

export function requireAmy(version: string): string {
  const root = amyRootFor(version);
  if (!existsSync(join(root, "lib"))) {
    throw new Error(
      `amy ${version} not found at ${root}. ` +
        `Download amy-${version}-<platform> and unpack it there (see README), or set AMY_ROOT.`,
    );
  }
  return root;
}
