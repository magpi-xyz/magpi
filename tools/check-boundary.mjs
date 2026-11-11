#!/usr/bin/env node
/**
 * Keeps things out of this repository that do not belong in a public SDK:
 * credentials, RPC endpoints, private source paths and internal references.
 *
 * It scans every file git would publish (tracked, plus untracked files that
 * are not ignored). Run it before every push; CI runs it too. It is a guard
 * against mistakes, not a proof: review what you add.
 *
 * Patterns are written so that this file does not match itself.
 */
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tracked = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);
// `--dist` also scans the built output, which is what the package ships and git ignores.
const walk = dir => existsSync(join(root, dir)) ? readdirSync(join(root, dir), {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]) : [];
const files = process.argv.includes('--dist') ? [...tracked, ...walk('dist')] : tracked;

/** Never scanned: third-party or generated content checked by other means. */
const skip = path =>
  path.startsWith('maintainers/')               // private tooling; removed from any published snapshot
  || path.startsWith('core/wasm/') || path.startsWith('dist/core/wasm/')   // generated binding, pinned by hash in core/UPSTREAM.json
  || path === 'package-lock.json' || path === 'LICENSE';
// The lockfile is full of registry links by nature: check only that every package comes from the public registry.
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const foreign = Object.entries(lock.packages ?? {}).filter(([, p]) => p.resolved && !p.resolved.startsWith('https:' + '//registry.npmjs.org/')).map(([name]) => name);
const binary = path => /\.(wasm|png|jpg|gif|ico|tgz|gz|zip)$/.test(path);

const rules = [
  // credentials
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/\b[1-9A-HJ-NP-Za-km-z]{86,88}\b/, 'a base58 string the length of a secret key'],
  [/\b(?:bearer|passw(?:or)?d|secret|mnemonic|seed phrase)\b\s*[:=]\s*['"]?\S{8,}/i, 'a credential'],
  [/[\w.+-]+@[\w-]+[.][\w.-]+/, 'an email address'],
  [/\b(?:api|secret|access)[-_ ]?(?:key|token)\b\s*[:=]\s*['"]?[A-Za-z0-9_\-]{16,}/i, 'an API key or token'],
  [/\bsk-[A-Za-z0-9]{20,}/, 'a secret key'],
  // endpoints: no URL at all belongs in source, tests, examples or docs
  [/(?:https?|wss?):[/][/]/, 'a URL'],
  [/\b\d{1,3}(?:[.]\d{1,3}){3}:\d{2,5}\b/, 'an IP address and port'],
  [/\b(?:heli[u]s|quik[n]ode|alch[e]my|trit[o]n|rpc[p]ool|synd[i]ca)\b/i, 'an RPC provider name'],
  // private references
  [/h[a]wk/i, 'a product or company name'],
  [/\bi[y]f\b/i, 'a product program name'],
  [/(?:^|[^\w.])(?:cr[a]tes|pr[o]grams)[/]/, 'a private source path'],
  [/d[o]cs[/](?:design|audit|operations|research)/, 'a private document path'],
  [/sh[e]rlock|code[r]abbit/i, 'an audit process name'],
  [/\b\w+[.]rs\b/, 'a private source file name'],
  [/magpi-(?:m[a]th|s[o]urces)\b/, 'a private package name'],
  [/[/]Users[/]|[/]home[/]\w+[/]/, 'a local filesystem path'],
];

const problems = [];
for (const path of files) {
  if (skip(path) || binary(path)) continue;
  let text = readFileSync(join(root, path), 'utf8');
  // Recorded account bytes are opaque base64: scan everything else in a fixture.
  if (path.startsWith('tests/fixtures/') && path.endsWith('.json')) text = text.replace(/"data":\s*"[A-Za-z0-9+/=]*"/g, '"data": ""');
  // Byte arrays long enough to be a seed or keypair, however they are wrapped across lines.
  if (/\[(?:\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*,?\s*\]/.test(text)) problems.push(`${path}: a byte array of 32 or more values (looks like a seed or keypair)`);
  if (path !== 'core/UPSTREAM.json' && /\b[0-9a-f]{64}\b/i.test(text) && !path.startsWith('core/src/') && !path.startsWith('dist/core/')) problems.push(`${path}: a 64-digit hex string (looks like a private key or hash)`);
  text.split('\n').forEach((line, index) => {
    for (const [pattern, what] of rules) if (pattern.test(line)) problems.push(`${path}:${index + 1}: ${what}: ${line.trim().slice(0, 110)}`);
  });
}
for (const name of foreign) problems.push(`package-lock.json: ${name} is not resolved from the public npm registry`);
if (problems.length) { console.error(problems.join('\n')); console.error(`\nboundary check failed: ${problems.length} finding(s)`); process.exit(1); }
console.log(`boundary check passed: ${files.filter(p => !skip(p) && !binary(p)).length} files scanned`);
