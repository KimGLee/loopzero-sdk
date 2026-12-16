import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  publishesEsmTypesOnly,
  toCommonJsDeclaration,
} from "../declaration-emit/commonjs-mirror.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EMIT = resolve(HERE, "../declaration-emit/emit.mjs");
// The consumer's compiler: the workspace TypeScript 5.x, not the 7.x the emitter runs.
const CONSUMER_TSC = resolve(HERE, "../../node_modules/typescript/bin/tsc");

type Exports = Record<string, { import: { types: string }; require: { types: string } }>;

function entry(name: string): Exports[string] {
  return { import: { types: `./dist/${name}.d.ts` }, require: { types: `./dist/${name}.d.cts` } };
}

/** A throwaway package: its manifest, a standalone tsconfig and the given sources. */
function fixture(opts: { outDir: string; exports: Exports; sources: Record<string, string> }) {
  const dir = mkdtempSync(join(tmpdir(), "declaration-emit-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", type: "module", exports: opts.exports }),
  );
  writeFileSync(
    join(dir, "tsconfig.build.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "Preserve",
        moduleResolution: "Bundler",
        strict: true,
        types: [],
        rootDir: "src",
        outDir: opts.outDir,
        declaration: true,
        emitDeclarationOnly: true,
        stripInternal: true,
      },
      include: ["src/**/*"],
    }),
  );
  for (const [file, text] of Object.entries(opts.sources)) {
    mkdirSync(dirname(join(dir, "src", file)), { recursive: true });
    writeFileSync(join(dir, "src", file), text);
  }
  return dir;
}

function emit(dir: string, args: string[] = []) {
  return spawnSync(process.execPath, [EMIT, ...args], { cwd: dir, encoding: "utf8" });
}

describe("declaration-emit", () => {
  it("test_an_entry_with_no_relative_import_gets_a_d_cts_identical_to_its_d_ts", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index"), "./extra": entry("extra") },
      sources: {
        "index.ts": "export const answer: number = 42;\n",
        "extra.ts": "export interface Extra { readonly id: string }\n",
      },
    });

    const result = emit(dir);

    expect(result.status, result.stderr).toBe(0);
    for (const name of ["index", "extra"]) {
      expect(readFileSync(join(dir, "dist", `${name}.d.cts`), "utf8")).toBe(
        readFileSync(join(dir, "dist", `${name}.d.ts`), "utf8"),
      );
    }
    expect(readFileSync(join(dir, "dist", "index.d.ts"), "utf8")).toContain(
      "export declare const answer: number;",
    );
  });

  it("test_a_commonjs_consumer_with_skip_lib_check_off_compiles_against_a_per_module_entry", () => {
    // #20: the `.d.cts` entry re-exported per-module `.d.ts` files, which a "type": "module"
    // package makes ES modules, so a node16 CommonJS consumer got TS1479 on every line.
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index") },
      sources: {
        "index.ts": 'export { Agent } from "./agent.js";\nexport type { Options } from "./nested/options.js";\n',
        "agent.ts":
          'import type { Options } from "./nested/options.js";\nexport class Agent { constructor(readonly options: Options) {} }\n',
        "nested/options.ts": "export interface Options { readonly name: string }\n",
      },
    });
    const emitted = emit(dir);
    expect(emitted.status, emitted.stderr).toBe(0);
    expect(readFileSync(join(dir, "dist", "index.d.cts"), "utf8")).toContain('from "./agent.cjs"');
    expect(existsSync(join(dir, "dist", "nested", "options.d.cts"))).toBe(true);

    const consumer = join(dir, "consumer");
    mkdirSync(join(consumer, "node_modules"), { recursive: true });
    symlinkSync(dir, join(consumer, "node_modules", "fixture"), "dir");
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ type: "commonjs" }));
    writeFileSync(
      join(consumer, "consumer.ts"),
      'import { Agent } from "fixture";\nexport const name: string = new Agent({ name: "a" }).options.name;\n',
    );
    writeFileSync(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "node16",
          moduleResolution: "node16",
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: [],
        },
        files: ["consumer.ts"],
      }),
    );

    const compiled = spawnSync(process.execPath, [CONSUMER_TSC, "-p", consumer], {
      encoding: "utf8",
    });

    expect(compiled.stdout).not.toMatch(/error TS/);
    expect(compiled.status).toBe(0);
  }, 60_000); // a TypeScript compile; a busy machine took longer than the 5 s default

  it("test_an_entry_named_apart_from_its_file_gets_an_entry_file_that_re_exports_it", () => {
    const dir = fixture({
      outDir: "dist/types",
      exports: { "./tool": entry("tool") },
      sources: {
        "tool.ts": "export const wide = 1;\nexport const narrow = 2;\nexport default narrow;\n",
        "tool-entry.ts": 'export { narrow, default } from "./tool.js";\n',
      },
    });

    const result = emit(dir, ["--entry", "tool=src/tool-entry.ts"]);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(dir, "dist", "tool.d.ts"), "utf8")).toBe(
      'export * from "./types/tool-entry.js";\nexport { default } from "./types/tool-entry.js";\n',
    );
    expect(existsSync(join(dir, "dist", "tool.d.cts"))).toBe(true);
  });

  it("test_an_entry_file_that_would_overwrite_an_emitted_declaration_fails_the_build", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { "./tool": entry("tool") },
      sources: {
        "tool.ts": "export const wide = 1;\n",
        "tool-entry.ts": 'export { wide } from "./tool.js";\n',
      },
    });

    const result = emit(dir, ["--entry", "tool=src/tool-entry.ts"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dist/tool.d.ts is an emitted declaration");
  });

  it("test_a_declared_entry_that_tsc_did_not_emit_fails_and_names_the_entry", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index"), "./missing": entry("missing") },
      sources: { "index.ts": "export const a = 1;\n" },
    });

    const result = emit(dir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("./missing: dist/missing.d.ts was not emitted");
  });

  it("test_a_type_error_fails_the_build_with_the_compiler_status", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index") },
      sources: { "index.ts": "export const a: number = 'not a number';\n" },
    });

    const result = emit(dir);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("TS2322");
  });
});

describe("toCommonJsDeclaration", () => {
  it("test_relative_js_specifiers_point_at_their_cjs_twins_in_every_import_form", () => {
    const { text, specifiers } = toCommonJsDeclaration(
      'export * from "./a.js";\nimport type { B } from "../b.js";\nexport type C = import("./c/index.js").C;\n',
    );

    expect(text).toBe(
      'export * from "./a.cjs";\nimport type { B } from "../b.cjs";\nexport type C = import("./c/index.cjs").C;\n',
    );
    expect(specifiers).toEqual(["./a.js", "../b.js", "./c/index.js"]);
  });

  it("test_a_relative_specifier_without_a_js_extension_is_reported_not_guessed", () => {
    const { text, unsupported } = toCommonJsDeclaration('export * from "./a";\n');

    expect(text).toBe('export * from "./a";\n');
    expect(unsupported).toEqual(['relative specifier "./a" does not end in .js']);
  });

  it("test_an_import_of_an_esm_only_package_becomes_a_type_import_in_import_resolution_mode", () => {
    const isEsmOnly = (specifier: string) => specifier === "esm-only";
    const { text } = toCommonJsDeclaration(
      'import * as ns from "esm-only";\nimport { a, type B } from "esm-only";\nimport { z } from "dual";\nexport type T = import("esm-only").T;\n',
      isEsmOnly,
    );

    expect(text).toBe(
      'import type * as ns from "esm-only" with { "resolution-mode": "import" };\n' +
        'import type { a, B } from "esm-only" with { "resolution-mode": "import" };\n' +
        'import { z } from "dual";\n' +
        'export type T = import("esm-only", { with: { "resolution-mode": "import" } }).T;\n',
    );
  });

  it("test_a_re_export_from_an_esm_only_package_is_reported", () => {
    const { unsupported } = toCommonJsDeclaration('export { a } from "esm-only";\n', () => true);

    expect(unsupported).toHaveLength(1);
    expect(unsupported[0]).toContain('"esm-only" publishes ES module types only');
  });
});

describe("publishesEsmTypesOnly", () => {
  it("test_a_module_package_without_a_require_condition_is_esm_only", () => {
    expect(publishesEsmTypesOnly({ type: "module", main: "dist/a.js" })).toBe(true);
    expect(publishesEsmTypesOnly({ type: "module", exports: { ".": { import: "./a.js" } } })).toBe(
      true,
    );
  });

  it("test_a_dual_or_commonjs_package_is_not_esm_only", () => {
    expect(
      publishesEsmTypesOnly({
        type: "module",
        exports: { ".": { import: "./a.js", require: "./a.cjs" } },
      }),
    ).toBe(false);
    expect(publishesEsmTypesOnly({ main: "index.js" })).toBe(false);
  });
});
