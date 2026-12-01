import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";

test("builds a new project and preserves the MoonBit manifest", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "mbts-build-"));
  const cli = join(import.meta.dirname, "cli.cjs");
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], { cwd: sandbox, encoding: "utf8" });
  try {
    run("new", "sample", "--user", "test");
    const manifest = join(sandbox, "sample", "moon.pkg");
    appendFileSync(manifest, '\n// Keep this comment 🌓\noptions(link: {"js": {"format": "esm", "exports": []}})\n');
    appendFileSync(
      join(sandbox, "sample", "sample.mbt"),
      "\n///|\npub fn[T] identity(value : T) -> T {\n  value\n}\n",
    );

    run("build", "sample");

    const written = readFileSync(manifest, "utf8");
    expect(written).toContain("// Keep this comment 🌓");
    expect(written).toContain('"format": "esm"');
    expect(written).toContain('"__jsglue_identity:identity"');
    expect(run("link", "sample/moon.pkg", "--dry-run")).toContain("Would write");
    expect(readFileSync(manifest, "utf8")).toBe(written);

    const url = pathToFileURL(join(sandbox, "sample", "dist", "sample.js")).href;
    const output = await import(/* @vite-ignore */ url);
    expect(output.hello()).toBe("Hello from sample!");
    expect(output.identity({ value: 42 })).toEqual({ value: 42 });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}, 30_000);
