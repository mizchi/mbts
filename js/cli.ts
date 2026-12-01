#!/usr/bin/env node
/**
 * mbts CLI - MoonBit TypeScript Type Generator
 *
 * Commands:
 *   mbts link <moon.pkg>       - Update link.js.exports from .mbti
 *   mbts dts <src> --out <dir> - Generate .d.ts from .mbti
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { plan_moon_pkg_exports } from "../_build/js/release/build/cli/cli.js";
import {
  extractExportSymbols,
  extractFunctionSignatures,
  getExportNames,
  generateDts,
  generateMbtiGlueCode,
  parseDts,
  generateMbt,
  generateMbti,
  type ExportSymbol,
  type FunctionSignature,
} from "./index.ts";

// ============================================================
// Utilities
// ============================================================

function findMbtiFile(dir: string): string | null {
  const candidates = ["pkg.generated.mbti", "lib.mbti", "main.mbti"];
  for (const name of candidates) {
    const filePath = path.join(dir, name);
    if (fs.existsSync(filePath)) {
      return filePath;
    }
  }
  // Also check for any .mbti file
  const files = fs.readdirSync(dir);
  const mbtiFile = files.find((f) => f.endsWith(".mbti"));
  if (mbtiFile) {
    return path.join(dir, mbtiFile);
  }
  return null;
}

function getPackageName(dir: string): string {
  const moonPkgPath = path.join(dir, "moon.pkg.json");
  if (fs.existsSync(moonPkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(moonPkgPath, "utf8"));
      if (pkg.name) return pkg.name;
    } catch {
      // ignore
    }
  }
  return path.basename(dir);
}

// ============================================================
// Commands
// ============================================================

interface LinkOptions {
  includeMethods?: boolean;
  targets?: ("js" | "wasm" | "wasm-gc")[];
  dryRun?: boolean;
}

/**
 * Update the package manifest using the interface's exported symbols.
 */
async function linkCommand(
  moonPkgPath: string,
  options: LinkOptions = {}
): Promise<string[]> {
  const { includeMethods = true, dryRun = false } = options;
  const targets = [...new Set(options.targets ?? ["js"])];
  if (targets.some((target) => !["js", "wasm", "wasm-gc"].includes(target))) {
    throw new Error("Targets must be js, wasm, or wasm-gc");
  }

  const resolvedPath = path.resolve(moonPkgPath);
  const isManifest = ["moon.pkg", "moon.pkg.json"].includes(path.basename(resolvedPath));
  const pkgDir = isManifest ? path.dirname(resolvedPath) : resolvedPath;
  const modernPath = path.join(pkgDir, "moon.pkg");
  const legacyPath = path.join(pkgDir, "moon.pkg.json");
  const pkgPath = isManifest
    ? resolvedPath
    : fs.existsSync(modernPath) || !fs.existsSync(legacyPath)
      ? modernPath
      : legacyPath;

  // Find .mbti file
  const mbtiPath = findMbtiFile(pkgDir);
  if (!mbtiPath) {
    console.error(`Error: No .mbti file found in ${pkgDir}`);
    console.error("Run 'moon info' first to generate .mbti files.");
    process.exit(1);
  }

  // Read .mbti content
  const mbtiContent = fs.readFileSync(mbtiPath, "utf8");

  // Extract function signatures for glue code generation
  const signatures = extractFunctionSignatures(mbtiContent);

  // Generate glue code for functions with type parameters
  const glueResult = generateMbtiGlueCode(signatures);
  const gluePath = path.join(pkgDir, "__jsglue.mbt");

  // Build export list with wrapper substitutions
  const wrapperMap = new Map<string, string>();
  for (const exp of glueResult.exports) {
    wrapperMap.set(exp.original, exp.wrapper);
  }

  // Get base export names
  const baseExports = getExportNames(mbtiContent, {
    includeMethods,
    publicOnly: true,
  });

  const isLegacy = pkgPath.endsWith(".json");
  const exports = baseExports
    .filter((name) => !name.startsWith("__jsglue_"))
    .map((name) => {
      const moonName = name.replace("$", "::");
      const wrapper = wrapperMap.get(moonName);
      const source = wrapper ?? (isLegacy ? name : moonName);
      return source === name || isLegacy ? source : `${source}:${name}`;
    });

  if (exports.length === 0) {
    console.warn("Warning: No public functions found to export.");
  }

  const source = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, "utf8") : "";
  const output = isLegacy
    ? updateLegacyExports(source, exports, targets, pkgPath)
    : updateModernExports(source, exports, targets);

  if (dryRun) {
    console.log("=== Would write to", pkgPath, "===");
    console.log(output);
    if (glueResult.exports.length > 0) {
      console.log("\n=== Would write to", gluePath, "===");
      console.log(glueResult.code);
    }
  } else {
    fs.writeFileSync(pkgPath, output);
    console.log(`Updated ${pkgPath}`);
    console.log(`  Exports: ${exports.length} functions`);
    console.log(`  Targets: ${targets.join(", ")}`);

    // Write glue code if there are wrapped functions
    if (glueResult.exports.length > 0) {
      fs.writeFileSync(gluePath, glueResult.code);
      console.log(`Generated ${gluePath}`);
      console.log(`  Wrapped: ${glueResult.exports.length} generic functions`);
    } else {
      // Remove existing glue file if no longer needed
      if (fs.existsSync(gluePath)) {
        fs.unlinkSync(gluePath);
        console.log(`Removed ${gluePath} (no generic functions to wrap)`);
      }
    }
  }
  return baseExports.filter((name) => !name.startsWith("__jsglue_"));
}

function updateLegacyExports(
  source: string,
  exports: string[],
  targets: string[],
  filename: string
): string {
  let manifest: { link?: Record<string, { exports?: string[] }> };
  try {
    manifest = source ? JSON.parse(source) : {};
  } catch {
    throw new Error(`Failed to parse ${filename}`);
  }
  manifest.link ??= {};
  for (const target of targets) {
    manifest.link[target] = { ...manifest.link[target], exports };
  }
  return JSON.stringify(manifest, null, 2) + "\n";
}

function updateModernExports(source: string, exports: string[], targets: string[]): string {
  const plan: {
    error?: string;
    edits?: { start: number; end: number; text: string }[];
  } = JSON.parse(plan_moon_pkg_exports(source, exports, targets));
  if (!plan.edits) {
    throw new Error(plan.error ?? "Failed to update moon.pkg");
  }
  // MoonBit source locations count Unicode code points.
  const points = Array.from(source);
  let cursor = points.length;
  let output = "";
  for (const edit of plan.edits.sort((left, right) => right.start - left.start)) {
    const start = edit.start < 0 ? points.length : edit.start;
    const end = edit.end < 0 ? points.length : edit.end;
    output = edit.text + points.slice(end, cursor).join("") + output;
    cursor = start;
  }
  return points.slice(0, cursor).join("") + output;
}


interface DtsOptions {
  out?: string;
  namespace?: boolean;
  preamble?: boolean;
  naming?: "preserve" | "camelCase";
}

/**
 * Generate .d.ts from .mbti
 */
async function dtsCommand(
  srcPath: string,
  options: DtsOptions = {}
): Promise<void> {
  const { out, namespace = false, preamble = false, naming = "preserve" } = options;

  // Resolve source path
  const resolvedSrc = path.resolve(srcPath);
  let srcDir: string;

  if (fs.statSync(resolvedSrc).isDirectory()) {
    srcDir = resolvedSrc;
  } else {
    srcDir = path.dirname(resolvedSrc);
  }

  // Find .mbti file
  const mbtiPath = findMbtiFile(srcDir);
  if (!mbtiPath) {
    console.error(`Error: No .mbti file found in ${srcDir}`);
    console.error("Run 'moon info' first to generate .mbti files.");
    process.exit(1);
  }

  // Determine output directory
  const outDir = out ? path.resolve(out) : srcDir;
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  // Get package name for output file name
  const pkgName = getPackageName(srcDir);
  const outputFileName = `${pkgName}.d.ts`;
  const outputPath = path.join(outDir, outputFileName);

  // Read .mbti content
  const mbtiContent = fs.readFileSync(mbtiPath, "utf8");

  // Generate .d.ts
  const dts = generateDts(mbtiContent, path.basename(mbtiPath), {
    namespace,
    preamble,
    naming,
  });

  // Write output
  fs.writeFileSync(outputPath, dts);
  console.log(`Generated ${outputPath}`);

  // Also extract symbols for info
  const symbols = extractExportSymbols(mbtiContent);
  const publicFns = symbols.filter((s) => s.isPublic);
  const genericFns = publicFns.filter((s) => s.typeParams.length > 0);
  console.log(
    `  Functions: ${publicFns.length} (${genericFns.length} with generics)`
  );
}

interface MbtOptions {
  out?: string;
  package?: string;
  mbti?: boolean;
}

interface NewOptions {
  user: string;
}

interface BuildOptions {
  out?: string;
  naming?: "preserve" | "camelCase";
}

/**
 * Create a new MoonBit project with mbts configuration
 */
async function newCommand(
  pkgName: string,
  options: NewOptions
): Promise<void> {
  let { user } = options;

  if (!user) {
    user = "username";
    console.warn("Warning: --user not specified, using 'username' as default");
  }

  // Create directory
  const projectDir = path.resolve(pkgName);
  if (fs.existsSync(projectDir)) {
    console.error(`Error: Directory '${pkgName}' already exists`);
    process.exit(1);
  }

  fs.mkdirSync(projectDir, { recursive: true });

  const moduleName = JSON.stringify(`${user}/${pkgName}`);
  const moonMod = `name = ${moduleName}

version = "0.0.1"

import {
  "mizchi/js@0.13.1",
}

license = "MIT"
preferred_target = "js"
`;
  fs.writeFileSync(path.join(projectDir, "moon.mod"), moonMod);

  const moonPkg = `import {
  "mizchi/js",
}

supported_targets = "js"
`;
  fs.writeFileSync(path.join(projectDir, "moon.pkg"), moonPkg);

  // Generate {pkgName}.mbt
  const libMbt = `// ${pkgName} - Generated by mbts

pub fn hello() -> String {
  "Hello from ${pkgName}!"
}
`;
  fs.writeFileSync(path.join(projectDir, `${pkgName}.mbt`), libMbt);

  // Generate .gitignore
  const gitignore = `.mooncakes
_build
dist
`;
  fs.writeFileSync(path.join(projectDir, ".gitignore"), gitignore);

  // Generate README.md
  const readme = `# ${pkgName}

## Build

\`\`\`bash
moon update
mbts build .
\`\`\`

## License

MIT
`;
  fs.writeFileSync(path.join(projectDir, "README.md"), readme);

  console.log(`Created new MoonBit project: ${pkgName}/`);
  console.log(`  moon.mod  - Module config (${user}/${pkgName})`);
  console.log(`  moon.pkg  - Package config`);
  console.log(`  ${pkgName}.mbt - Source file`);
  console.log(`  .gitignore     - Git ignore`);
  console.log(`  README.md      - Documentation`);
  console.log(`\nNext steps:`);
  console.log(`  cd ${pkgName}`);
  console.log(`  moon update`);
  console.log(`  mbts build .`);
}

function moduleRelativePath(from: string, to: string): string {
  const relative = path.relative(from, to).split(path.sep).join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

function generateDistPackageJson(pkgName: string, outDir: string, artifactDir: string): string {
  const pkg = {
    name: pkgName,
    type: "module",
    license: "MIT",
    exports: {
      ".": {
        types: `./${outDir}/${pkgName}.d.ts`,
        default: `./${outDir}/${pkgName}.js`,
      },
    },
    files: [outDir, artifactDir],
  };
  return JSON.stringify(pkg, null, 2) + "\n";
}

/**
 * Run moon check, moon info, mbts link, moon build, and generate dist files
 */
async function buildCommand(
  targetPath: string,
  options: BuildOptions = {}
): Promise<void> {
  const { naming = "preserve" } = options;
  const outDir = options.out || "dist";

  const resolvedPath = path.resolve(targetPath);
  let pkgDir: string;

  if (fs.statSync(resolvedPath).isDirectory()) {
    pkgDir = resolvedPath;
  } else {
    pkgDir = path.dirname(resolvedPath);
  }

  const runMoon = (args: string[], description: string): void => {
    console.log(`\n> ${description}`);
    execFileSync("moon", args, { cwd: pkgDir, stdio: "inherit" });
  };

  const pkgName = getPackageName(pkgDir);
  runMoon(["check", "--target", "js", "."], "Type checking");
  runMoon(["info", "--target", "js", "."], "Generating .mbti");

  console.log("\n> Updating exports");
  const exports = await linkCommand(pkgDir, { includeMethods: true, targets: ["js"] });
  console.log("\n> Building for JS target");
  const stdout = execFileSync(
    "moon",
    ["build", "--target", "js", "--release", "--output-json", "."],
    { cwd: pkgDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
  );
  const artifact = stdout.trim().split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find((item) => item.$message_type === "artifact" && item.target_backend === "js");
  if (!artifact) {
    throw new Error(`MoonBit did not produce a JS artifact for ${pkgDir}`);
  }

  const distPath = path.join(pkgDir, outDir);
  fs.mkdirSync(distPath, { recursive: true });
  console.log("\n> Generating .d.ts");
  await dtsCommand(pkgDir, { out: distPath, naming });

  const jsGluePath = path.join(distPath, `${pkgName}.js`);
  const importPath = moduleRelativePath(distPath, artifact.path);
  fs.writeFileSync(jsGluePath, `// Generated by mbts build - DO NOT EDIT\nexport { ${exports.join(", ")} } from ${JSON.stringify(importPath)};\n`);
  console.log(`Generated ${jsGluePath}`);

  const rootPkgJsonPath = path.join(pkgDir, "package.json");
  const artifactDir = path.relative(pkgDir, path.dirname(artifact.path)).split(path.sep).join("/");
  fs.writeFileSync(rootPkgJsonPath, generateDistPackageJson(pkgName, outDir, artifactDir));
  console.log(`Generated ${rootPkgJsonPath}`);

  console.log("\n✓ Build completed successfully");
  console.log(`  Output: ${distPath}/`);
}

/**
 * Generate .mbt (and optionally .mbti) from .d.ts
 */
async function mbtCommand(
  dtsPath: string,
  options: MbtOptions = {}
): Promise<void> {
  const { out, package: packageName, mbti: generateMbtiFile = false } = options;

  // Resolve source path
  const resolvedSrc = path.resolve(dtsPath);

  if (!fs.existsSync(resolvedSrc)) {
    console.error(`Error: File not found: ${resolvedSrc}`);
    process.exit(1);
  }

  if (!resolvedSrc.endsWith(".d.ts") && !resolvedSrc.endsWith(".ts")) {
    console.error("Error: Input file must be a .d.ts or .ts file");
    process.exit(1);
  }

  // Determine output directory
  const srcDir = path.dirname(resolvedSrc);
  const outDir = out ? path.resolve(out) : srcDir;
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  // Determine output file names
  const baseName = path.basename(resolvedSrc).replace(/\.d\.ts$/, "").replace(/\.ts$/, "");
  const mbtOutputPath = path.join(outDir, `${baseName}.mbt`);
  const mbtiOutputPath = path.join(outDir, `${baseName}.mbti`);

  // Read .d.ts content
  const dtsContent = fs.readFileSync(resolvedSrc, "utf8");

  // Parse and generate
  const binding = parseDts(dtsContent, path.basename(resolvedSrc), {
    packageName: packageName || "",
  });

  // Generate .mbt
  const mbtCode = generateMbt(binding);
  fs.writeFileSync(mbtOutputPath, mbtCode);
  console.log(`Generated ${mbtOutputPath}`);

  // Optionally generate .mbti
  if (generateMbtiFile) {
    const mbtiCode = generateMbti(binding);
    fs.writeFileSync(mbtiOutputPath, mbtiCode);
    console.log(`Generated ${mbtiOutputPath}`);
  }

  // Print summary
  console.log(`  Types: ${binding.types.length}`);
  console.log(`  Functions: ${binding.functions.length}`);
  console.log(`  Extern types: ${binding.externTypes.length}`);
}

// ============================================================
// CLI Parser
// ============================================================

function printUsage(): void {
  console.log(`
mbts - MoonBit TypeScript Type Generator

Usage:
  mbts new <pkgname> --user <name>  Create a new MoonBit project
  mbts build <path>                 Build project (check, build, link, dts)
  mbts link <path>                  Update moon.pkg with exports from .mbti
  mbts dts <src> [--out <dir>]      Generate .d.ts from .mbti
  mbts mbt <file.d.ts> [options]    Generate .mbt from .d.ts

Commands:
  new     Create a new MoonBit project with mizchi/js dependency
          <pkgname> is the project directory name
          --user <name> is required for module naming (user/pkgname)

  build   Run full build pipeline:
          moon check -> moon info -> mbts link -> moon build --target js -> mbts dts

  link    Update a package manifest's link exports
          <path> can be a directory or a moon.pkg path

  dts     Generate TypeScript definition file from .mbti
          <src> is the source directory containing .mbti

  mbt     Generate MoonBit FFI bindings from .d.ts
          <file.d.ts> is the TypeScript definition file

Options:
  --user <name>     Username for module naming (new command, required)
  --out <dir>       Output directory for generated files
  --package <name>  Package name for generated .mbt file (mbt command)
  --mbti            Also generate .mbti interface file (mbt command)
  --no-methods      Exclude methods from exports (link command)
  --targets <list>  Comma-separated targets: js,wasm,wasm-gc (default: js)
  --namespace       Wrap output in namespace (dts command)
  --preamble        Include runtime type preamble (dts command)
  --naming <type>   Function naming: preserve (default) or camelCase
  --dry-run         Show what would be done without writing files
  --help, -h        Show this help message

Examples:
  # Create a new project
  $ mbts new myapp --user myname
  $ cd myapp && moon update && moon check

  # Full build pipeline
  $ mbts build .

  # Generate .mbt from .d.ts
  $ mbts mbt lib.d.ts --out src --package myapp

  # Generate .mbt and .mbti together
  $ mbts mbt lib.d.ts --mbti

  # Update exports after running 'moon info'
  $ moon info
  $ mbts link src/moon.pkg

  # Generate .d.ts to js/ directory
  $ mbts dts src --out js

  # Export for multiple targets
  $ mbts link src --targets js,wasm-gc
`);
}

function parseArgs(args: string[]): {
  command: string;
  positional: string[];
  options: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  let command = "";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith("-")) {
        options[key] = nextArg;
        i++;
      } else {
        options[key] = true;
      }
    } else if (arg.startsWith("-")) {
      const key = arg.slice(1);
      options[key] = true;
    } else if (!command) {
      command = arg;
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, options };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const { command, positional, options } = parseArgs(args);

  if (options.help || options.h || args.length === 0) {
    printUsage();
    process.exit(0);
  }

  switch (command) {
    case "new": {
      const pkgName = positional[0];
      if (!pkgName) {
        console.error("Error: Missing package name argument for 'new' command");
        console.error("Usage: mbts new <pkgname> --user <username>");
        process.exit(1);
      }
      await newCommand(pkgName, {
        user: options.user as string,
      });
      break;
    }

    case "build": {
      const target = positional[0] || ".";
      const naming = options.naming === "camelCase" ? "camelCase" : "preserve";
      await buildCommand(target, {
        out: options.out as string | undefined,
        naming,
      });
      break;
    }

    case "link": {
      const target = positional[0];
      if (!target) {
        console.error("Error: Missing path argument for 'link' command");
        console.error("Usage: mbts link <path>");
        process.exit(1);
      }
      const targets: ("js" | "wasm" | "wasm-gc")[] = options.targets
        ? (options.targets as string).split(",") as ("js" | "wasm" | "wasm-gc")[]
        : ["js"];
      await linkCommand(target, {
        includeMethods: !options["no-methods"],
        targets,
        dryRun: !!options["dry-run"],
      });
      break;
    }

    case "dts": {
      const src = positional[0];
      if (!src) {
        console.error("Error: Missing source path argument for 'dts' command");
        console.error("Usage: mbts dts <src> [--out <dir>]");
        process.exit(1);
      }
      const naming = options.naming === "camelCase" ? "camelCase" : "preserve";
      await dtsCommand(src, {
        out: options.out as string | undefined,
        namespace: !!options.namespace,
        preamble: !!options.preamble,
        naming,
      });
      break;
    }

    case "mbt": {
      const dtsFile = positional[0];
      if (!dtsFile) {
        console.error("Error: Missing .d.ts file argument for 'mbt' command");
        console.error("Usage: mbts mbt <file.d.ts> [--out <dir>] [--package <name>] [--mbti]");
        process.exit(1);
      }
      await mbtCommand(dtsFile, {
        out: options.out as string | undefined,
        package: options.package as string | undefined,
        mbti: !!options.mbti,
      });
      break;
    }

    default:
      console.error(`Error: Unknown command '${command}'`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
