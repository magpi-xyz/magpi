#!/usr/bin/env node
/**
 * Writes a clean snapshot of this repository for publishing: every tracked
 * file except the private `maintainers/` folder, with no git history.
 *
 *   node maintainers/publish-snapshot.mjs <empty target directory>
 *
 * It refuses to run on a dirty tree, verifies the snapshot from the inside,
 * and stops there. Creating the public repository, committing and pushing are
 * done by a person.
 */
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] && resolve(process.argv[2]);
const fail = message => { console.error(`publish-snapshot: ${message}`); process.exit(1); };
if (!target) fail('usage: node maintainers/publish-snapshot.mjs <empty target directory>');
if (existsSync(target) && readdirSync(target).length) fail(`${target} is not empty`);
const git = (...args) => execFileSync('git', ['-C', root, ...args]).toString();
if (git('status', '--porcelain').trim()) fail('the working tree has uncommitted changes; commit or stash them first');

const files = git('ls-files', '-z').split('\0').filter(Boolean).filter(path => !path.startsWith('maintainers/'));
mkdirSync(target, {recursive: true});
for (const path of files) { mkdirSync(dirname(join(target, path)), {recursive: true}); cpSync(join(root, path), join(target, path)); }
if (existsSync(join(target, 'maintainers'))) fail('maintainers/ leaked into the snapshot');

// Verify from inside the copy, as a stranger would see it.
execFileSync('git', ['init', '-q', '-b', 'main', target]);
execFileSync('git', ['-C', target, 'add', '-A']);
execFileSync(process.execPath, [join(target, 'tools/check-core.mjs')], {stdio: 'inherit'});
execFileSync(process.execPath, [join(target, 'tools/check-boundary.mjs')], {stdio: 'inherit'});
console.log(`\nSnapshot of ${git('rev-parse', '--short', 'HEAD').trim()} written to ${target} (${files.length} files, staged, not committed).`);
console.log('Next, by hand: read the snapshot once, run `npm ci && npm run check` in it, commit, create the public repository, push.');
