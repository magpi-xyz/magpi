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
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);

/** Never scanned: third-party or generated content checked by other means. */
const skip = path =>
  path.startsWith('maintainers/')               // private tooling; removed from any published snapshot
  || path.startsWith('core/wasm/')              // generated binding, pinned by hash in core/UPSTREAM.json
  || path === 'package-lock.json' || path === 'LICENSE';
const binary = path => /\.(wasm|png|jpg|gif|ico|tgz|gz|zip)$/.test(path);

const rules = [
  // credentials
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/\[(?:\s*\d{1,3}\s*,){63}\s*\d{1,3}\s*\]/, 'a 64-byte array (looks like a keypair)'],
  [/\b(?:api|secret|access)[-_ ]?(?:key|token)\b\s*[:=]\s*['"]?[A-Za-z0-9_\-]{16,}/i, 'an API key or token'],
  [/\bsk-[A-Za-z0-9]{20,}/, 'a secret key'],
  // endpoints: no URL at all belongs in source, tests, examples or docs
  [/https?:[/][/]/, 'a URL'],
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
  text.split('\n').forEach((line, index) => {
    for (const [pattern, what] of rules) if (pattern.test(line)) problems.push(`${path}:${index + 1}: ${what}: ${line.trim().slice(0, 110)}`);
  });
}
if (problems.length) { console.error(problems.join('\n')); console.error(`\nboundary check failed: ${problems.length} finding(s)`); process.exit(1); }
console.log(`boundary check passed: ${files.filter(p => !skip(p) && !binary(p)).length} files scanned`);
