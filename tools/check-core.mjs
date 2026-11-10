#!/usr/bin/env node
/**
 * Verifies that `core/` is exactly what `core/UPSTREAM.json` records.
 *
 * `core/` is generated from the upstream Magpi SDK and is not edited here: a
 * change belongs upstream. This check fails when a generated file was edited,
 * added or removed by hand.
 */
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'core/UPSTREAM.json'), 'utf8'));
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const walk = dir => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });

const expected = new Map([...Object.entries(lock.files).map(([path, entry]) => [path, entry.sha256]), ...Object.entries(lock.wasm).map(([name, digest]) => [`core/wasm/${name}`, digest])]);
const problems = [];
for (const [path, digest] of expected) {
  try { if (sha256(join(root, path)) !== digest) problems.push(`${path}: differs from core/UPSTREAM.json (generated files are not edited here)`); }
  catch { problems.push(`${path}: missing`); }
}
for (const path of walk(join(root, 'core')).map(p => relative(root, p).split('\\').join('/'))) {
  if (path !== 'core/UPSTREAM.json' && !expected.has(path)) problems.push(`${path}: not recorded in core/UPSTREAM.json`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`core verified: ${expected.size} files match upstream ${lock.commit.slice(0, 8)}`);
