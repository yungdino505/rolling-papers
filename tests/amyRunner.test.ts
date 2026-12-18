// The CPU trap: the one amy failure that has no message of its own.
//
// amy's bundled secp256k1 is built for AVX2. On an older chip it traps with SIGILL while loading,
// before it can print anything, and `amy --help` still works — so the app used to see a working amy
// and a pairing that failed, and told the person to check their signer. These tests pin the two
// halves of the fix: recognising the crash, and putting a sentence in front of the silence.
//
// Nothing here traps a CPU. The exit codes and the text are what a real trap produces.

import { describe, expect, test } from "bun:test";
import { CPU_ADVICE, cpuTrap, withCpuAdvice } from "../src/amyRunner";

describe("cpuTrap", () => {
  test("132 is 128 plus SIGILL", () => {
    expect(cpuTrap(132, "")).toBe(true);
  });

  test("Windows reports STATUS_ILLEGAL_INSTRUCTION, signed or unsigned", () => {
    expect(cpuTrap(3221225501, "")).toBe(true);
    expect(cpuTrap(-1073741795, "")).toBe(true);
  });

  test("a JVM that survives the trap to complain names it in words", () => {
    const hsErr =
      "#  SIGILL (0x4) at pc=0x00007f3c1e2a4b10, pid=8124\n" +
      "Problematic frame:\nC  [libsecp256k1.so+0x1f4a]\n";
    expect(cpuTrap(1, hsErr)).toBe(true);
  });

  test("a build with debug symbols names the function that trapped", () => {
    expect(cpuTrap(1, "secp256k1_selftest_sha256")).toBe(true);
  });

  test("amy refusing a request is not a trap", () => {
    expect(cpuTrap(1, '{"error":"bad args","detail":"unknown option --relay"}')).toBe(false);
    expect(cpuTrap(1, "amy exited without a pairing offer")).toBe(false);
    expect(cpuTrap(124, "")).toBe(false);
    expect(cpuTrap(0, "")).toBe(false);
  });
});

describe("withCpuAdvice", () => {
  test("puts the sentence first, which is the line callers quote", () => {
    const out = withCpuAdvice(132, "Illegal instruction (core dumped)");
    expect(out.split("\n")[0]).toBe(CPU_ADVICE);
    expect(out).toContain("core dumped");
  });

  test("says it alone when amy said nothing at all", () => {
    expect(withCpuAdvice(132, "")).toBe(CPU_ADVICE);
  });

  test("leaves an ordinary failure exactly as it was", () => {
    const said = "amy: no identity in this account";
    expect(withCpuAdvice(1, said)).toBe(said);
  });

  test("the sentence blames the CPU, clears the signer, and names the check", () => {
    expect(CPU_ADVICE).toContain("cannot sign");
    expect(CPU_ADVICE).toContain("Nothing is wrong with your signer");
    expect(CPU_ADVICE).toContain("grep -c avx2 /proc/cpuinfo");
  });

  test("it is written without an em dash", () => {
    expect(CPU_ADVICE).not.toContain("\u2014");
  });
});
