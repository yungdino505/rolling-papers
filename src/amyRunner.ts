// The one seam between this app and amy.
//
// Every call to amy goes through here. Nothing else in the codebase spawns a process.
//
// Windows notes that are load-bearing:
//   - We do NOT use bin\amy.bat. The .bat runs
//       java -Djava.awt.headless=true -cp "<root>\lib\*" com.vitorpamplona.amethyst.cli.MainKt %*
//     and `%*` re-parses every argument through cmd.exe, which mangles JSON in --tags.
//     Instead we invoke the bundled java.exe directly with an argv array: no shell, no quoting.
//   - amy writes the JSON contract to stdout and JVM warnings (--enable-native-access) to
//     stderr. Never treat non-empty stderr as failure. Trust the exit code.
//   - Exit codes are contractual: 0 ok, 1 error, 2 bad args, 124 timeout. A CPU trap is not on
//     that list: see CPU_ADVICE below.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { dataDir, resolveAmy } from "./paths";

export const AMY_VERSION = "1.22.0";

/**
 * Where the passphrase amy is handed lives, and why it exists at all.
 *
 * amy's `auto` secret backend uses the OS keychain (macOS `security`, Linux `secret-tool`) and
 * falls back to a NIP-49 ncryptsec blob, which wants a passphrase on *every* call — including
 * the one that writes a freshly paired bunker. Windows and a headless box have no keychain, so
 * with no passphrase source the pairing completes its handshake, the signer approves, and then
 * amy dies at the last step. Its complaint names the wrong problem, and the phone has already
 * said yes to a connection the machine then forgets.
 *
 * So the app keeps its own: 32 random bytes in the data folder, mode 0600, never shown and never
 * typed. It guards amy's local *transport* key — the one that talks to the bunker — not the
 * user's key, which stays on their signer and never arrives here. `--passphrase-file` rather
 * than $AMY_PASSPHRASE because the pairing child needs it too, and pairing is spawned with its
 * own argv.
 */
export function passphraseFile(): string {
  const dir = dataDir();
  const path = join(dir, "amy-passphrase");
  if (existsSync(path)) return path;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  return path;
}

/**
 * The bundled runtime ships `java.exe` on Windows and `java` elsewhere. Everything else about
 * this app is platform-neutral (Bun, bun:sqlite, 127.0.0.1, plain HTML), so this is the only
 * place the OS leaks in — and the only thing to change when the vendored build is not the
 * Windows one.
 */
export function javaBinary(platform: string = process.platform): string {
  return platform === "win32" ? "java.exe" : "java";
}

export interface AmyResult {
  code: number;
  /** Parsed stdout JSON (amy --json emits one JSON object per success). */
  json: unknown | null;
  stdout: string;
  stderr: string;
}

/**
 * The one failure amy cannot report itself.
 *
 * amy's bundled secp256k1 is built for AVX2. On an older x86 chip the library traps with SIGILL in
 * `secp256k1_selftest_sha256` while it loads: no JSON, no message, just a dead process. `amy --help`
 * still works, because it never loads the library, so the app saw a working amy and a pairing that
 * failed — and told the person to check their signer, which was never the problem.
 *
 * This is the only place a crash becomes a sentence the person can act on. `runAmy` prepends it to
 * stderr, so every caller that quotes amy's output quotes this too (`firstLine` in publish.ts), and
 * `pairing.ts` applies it to the pairing child's own buffer for the same reason.
 */
export const CPU_ADVICE =
  "this machine cannot sign: amy's bundled secp256k1 needs AVX2, and this CPU trapped with an " +
  "illegal instruction while loading it. Nothing is wrong with your signer or your pairing. An " +
  "Intel Core CPU from 2013 or later (Haswell), or any AMD Ryzen, has AVX2; Pentium- and " +
  "Celeron-branded chips never do. Linux: `grep -c avx2 /proc/cpuinfo` answers it.";

/**
 * Exit codes that mean the CPU refused an instruction rather than amy refusing the request.
 *
 * 132 is 128+SIGILL on Linux and macOS. Windows reports STATUS_ILLEGAL_INSTRUCTION (0xC000001D)
 * either as the raw value or signed, depending on who is asking.
 */
const CPU_TRAP_CODES: readonly number[] = [132, 3221225501, -1073741795];

export function cpuTrap(code: number, output: string): boolean {
  if (CPU_TRAP_CODES.includes(code)) return true;
  // A JVM that survives the trap to complain about it names it in words instead of an exit code,
  // and a build with debug symbols names the function that trapped.
  return /SIGILL|illegal instruction|0xc000001d|secp256k1_selftest/i.test(output);
}

/** The sentence to show instead of amy's silence. Unchanged output when it was not a CPU trap. */
export function withCpuAdvice(code: number, stderr: string): string {
  return cpuTrap(code, stderr) ? (stderr ? `${CPU_ADVICE}\n${stderr}` : CPU_ADVICE) : stderr;
}

export interface AmyOptions {
  /** Account name from `~/.amy/<account>`. Required for anything that signs. */
  account?: string;
  /** argv after the global flags, e.g. ["event", "--kind", "30023", ...]. */
  argv: string[];
  /** Written to the child's stdin (e.g. a signed event for `publish`). */
  stdin?: string;
  /** Extra global flags, e.g. ["--secret-backend", "ncryptsec"]. */
  flags?: string[];
}

/** How to start amy: a PATH install runs directly, a bundled copy runs through its own JVM. */
function launchPrefix(): { cmd: string[]; jvmFlags: string[] } {
  const source = resolveAmy(AMY_VERSION);

  // A distro/Homebrew install is its own launcher — JVM flags would be passed as arguments.
  if (source.mode === "path") return { cmd: [source.binary], jvmFlags: [] };

  const root = source.root;
  if (!existsSync(join(root, "lib"))) {
    throw new Error(
      `amy ${AMY_VERSION} not found at ${root}, and no \`amy\` on PATH. ` +
        `Install amy (a package or release zip), unpack it into ${root}, or set AMY_ROOT.`,
    );
  }
  const java = join(root, "runtime", "bin", javaBinary());
  if (!existsSync(java)) throw new Error(`bundled JVM missing: ${java}`);

  return {
    cmd: [java],
    // Without these, amy writes JSON in the platform charset and non-ASCII comes back mangled.
    jvmFlags: [
      "-Djava.awt.headless=true",
      "-Dstdout.encoding=UTF-8",
      "-Dstderr.encoding=UTF-8",
      "-Dstdin.encoding=UTF-8",
      "-cp",
      join(root, "lib", "*"),
      "com.vitorpamplona.amethyst.cli.MainKt",
    ],
  };
}

/**
 * The exact argv for any amy invocation. Exported because a long-running call (pairing) needs
 * the same launch rules as the short ones, and duplicating them is how they drift.
 */
export function buildCommand(argv: string[], globalFlags: string[] = ["--json"]): string[] {
  const launch = launchPrefix();
  return [
    ...launch.cmd,
    ...launch.jvmFlags,
    ...globalFlags,
    "--passphrase-file",
    passphraseFile(),
    ...argv,
  ];
}

export async function runAmy(opts: AmyOptions): Promise<AmyResult> {
  const globalFlags = ["--json", ...(opts.flags ?? [])];
  if (opts.account) globalFlags.push("--account", opts.account);

  const cmd = buildCommand(opts.argv, globalFlags);

  const proc = Bun.spawn({
    cmd,
    stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  // Success objects go to stdout, failures go to stderr as {"error","detail"}. Parse both,
  // or a refused publish looks like silence. The JSON is read from amy's own stderr, before the
  // CPU sentence is prefixed to it.
  return { code, stdout, stderr: withCpuAdvice(code, stderr), json: parseJson(stdout) ?? parseJson(stderr) };
}

/** amy --json prints one JSON object; ignore anything else on stdout. */
function parseJson(stdout: string): unknown | null {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith("{") && !line.startsWith("[")) continue;
    try {
      return JSON.parse(line);
    } catch {
      // keep looking
    }
  }
  return null;
}
