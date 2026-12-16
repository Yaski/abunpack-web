#!/usr/bin/env node
// Builds the WebAssembly module the page loads: cargo -> wasm-bindgen -> web/wasm.
//
//   node tools/build-wasm.mjs
//
// Works the same on Windows, macOS and Linux: it only needs cargo, rustup and wasm-bindgen-cli on
// the PATH. wasm-opt (Binaryen) is optional and is used when present.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = "wasm32-unknown-unknown";
const crate = "abunpack-web";
const wasm = join(root, "target", target, "release", "abunpack_web.wasm");
const out = join(root, "web", "wasm");

// cargo and wasm-bindgen usually live in the user's cargo bin, which a plain shell may not expose.
process.env.PATH = `${join(homedir(), ".cargo", "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root, ...options });
  if (result.error) {
    throw new Error(`${command} could not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status})`);
  }
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", cwd: root });
  if (result.error || result.status !== 0) return null;
  return `${result.stdout}${result.stderr}`.trim();
}

if (!existsSync(join(root, "unbound", "crates", "unbound-bundle", "Cargo.toml"))) {
  console.error(
    "the Unbound submodule is not checked out: run `node tools/bootstrap.mjs` " +
      "(or `git submodule update --init unbound`)",
  );
  process.exit(1);
}

const installed = capture("rustup", ["target", "list", "--installed"]);
if (installed && !installed.split(/\s+/).includes(target)) {
  console.log(`installing the ${target} target...`);
  run("rustup", ["target", "add", target]);
}

run("cargo", ["build", "--release", "--target", target, "-p", crate]);

// The wasm-bindgen crate and its CLI must match exactly, or loading fails with a schema mismatch.
const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
const match = lock.match(/name = "wasm-bindgen"\nversion = "([^"]+)"/);
if (!match) throw new Error("wasm-bindgen is not in Cargo.lock");
const version = match[1];

const cli = capture("wasm-bindgen", ["--version"]);
if (!cli || !cli.includes(version)) {
  console.error(
    `wasm-bindgen-cli ${version} is required (found: ${cli || "nothing"}).\n` +
      `Install it with: cargo install wasm-bindgen-cli --version ${version} --locked`,
  );
  process.exit(1);
}

mkdirSync(out, { recursive: true });
// The page imports this package as `abunpack_wasm`, the name worker.ts expects.
run("wasm-bindgen", [
  "--target",
  "web",
  "--out-dir",
  out,
  "--out-name",
  "abunpack_wasm",
  wasm,
]);

const bundled = join(out, "abunpack_wasm_bg.wasm");
if (capture("wasm-opt", ["--version"]) !== null) {
  run("wasm-opt", ["-Oz", "-o", bundled, bundled]);
}

const bytes = statSync(bundled).size;
console.log(`wasm: ${out} (${bytes.toLocaleString("en-US")} bytes)`);
