#!/usr/bin/env node
// Prepares a fresh checkout: the Unbound submodule and the edits this project makes to it.
//
//   node tools/bootstrap.mjs
//
// The submodule is pinned to a commit of https://github.com/ShayperCool/unbound (a large
// repository, so the first fetch takes a while). The edits are then applied by
// tools/unbound_changes.mjs, which is idempotent: running this again changes nothing.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.PATH = `${join(homedir(), ".cargo", "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`;

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root });
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status})`);
  }
}

const submodule = join(root, "unbound", "crates", "unbound-bundle", "Cargo.toml");
if (!existsSync(submodule)) {
  console.log("fetching the Unbound submodule (large repository, this takes a while)...");
  run("git", ["submodule", "update", "--init", "unbound"]);
}

run(process.execPath, [join("tools", "unbound_changes.mjs"), "--apply"]);

console.log("");
console.log("ready: `node tools/build-wasm.mjs` builds the module, then `npm install && npm run dev` in web/.");
