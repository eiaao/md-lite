#!/usr/bin/env node
// Contract check (contract.md): every command the front end invokes must be one Rust registers
// with generate_handler!. The other direction is informational: the contract keeps commands the
// front end does not call (take_recovery, get_prefs, positions, reveal, system open, dev window).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

// The front end: the platform layer (src/platform/tauri.js) passes `invoke` through, so the
// command names appear at every call site as `invoke('name'`.
const called = new Set();
for (const file of walk(join(root, 'src'))) {
  if (!/\.(js|svelte)$/.test(file)) continue;
  for (const match of readFileSync(file, 'utf8').matchAll(/\binvoke\(\s*(['"])([a-z_]+)\1/g)) called.add(match[2]);
}

// Rust: generate_handler! (through the handlers! macro in lib.rs) registers `commands::name`.
const registered = new Set();
for (const file of walk(join(root, 'src-tauri', 'src'))) {
  if (!file.endsWith('.rs')) continue;
  for (const match of readFileSync(file, 'utf8').matchAll(/\bcommands::([a-z_]+)/g)) registered.add(match[1]);
}

const missing = [...called].filter((name) => !registered.has(name)).sort();
const extra = [...registered].filter((name) => !called.has(name)).sort();

for (const name of missing) console.error(`the front end invokes '${name}', but Rust does not register it`);
if (extra.length) console.log(`registered, not called by the front end: ${extra.join(', ')}`);
if (missing.length) {
  console.error(`${missing.length} invoked command(s) missing on the Rust side`);
  process.exit(1);
}
console.log(`contract ok: all ${called.size} invoked commands are registered`);
