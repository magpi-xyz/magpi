#!/usr/bin/env node
/**
 * Regenerates `core/` from the upstream Magpi repository.
 *
 *   node maintainers/export-core.mjs --from <upstream checkout> --ref <git ref> [--sdk-package <tgz>]
 *
 * The manifest (`maintainers/export-manifest.json`) is the boundary: every upstream SDK
 * source file is listed there as copied, picked (only named symbols), or excluded
 * with a reason. The export fails closed when
 *   - an upstream file is not classified, or a manifest entry matches nothing;
 *   - an exported file still imports an excluded module;
 *   - a forbidden term survives in the output;
 *   - a declared redaction no longer matches (the upstream text changed);
 *   - the SDK package that supplies the WASM binding is not the one upstream pinned.
 *
 * Output: `core/src/*.ts`, `core/wasm/*`, and `core/UPSTREAM.json` (provenance and
 * a hash for every generated file; `tools/check-core.mjs` verifies them).
 */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { console.error(`export-core: ${message}`); process.exit(1); };

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) fail(`unexpected argument ${key}`);
    out[key.slice(2)] = argv[++i];
  }
  if (!out.from || !out.ref) fail('usage: --from <upstream checkout> --ref <git ref> [--sdk-package <tgz>]');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const upstream = resolve(args.from);
const git = (...a) => execFileSync('git', ['-C', upstream, ...a], {maxBuffer: 1 << 28});
const manifest = JSON.parse(readFileSync(join(ROOT, 'maintainers/export-manifest.json'), 'utf8'));
const commit = git('rev-parse', `${args.ref}^{commit}`).toString().trim();
const SRC = manifest.upstream.sourceRoot; // e.g. sdk/typescript/src
const show = path => git('show', `${commit}:${path}`);

// ---------------------------------------------------------------- classification
const upstreamFiles = git('ls-tree', '-r', '--name-only', commit, SRC).toString().split('\n').filter(Boolean)
  .map(p => p.slice(SRC.length + 1)).filter(p => !p.includes('/'));
const matches = (pattern, name) => pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name;
const copy = new Map(Object.entries(manifest.copy));
const pick = new Map(Object.entries(manifest.pick));
const exclude = Object.entries(manifest.exclude);
const used = new Set();
const plan = [];
for (const name of upstreamFiles) {
  const hits = [];
  if (copy.has(name)) hits.push(['copy', name]);
  if (pick.has(name)) hits.push(['pick', name]);
  for (const [pattern] of exclude) if (matches(pattern, name) && !(pattern.endsWith('*') && hits.length)) hits.push(['exclude', pattern]);
  if (hits.length === 0) fail(`upstream file ${name} is not classified in maintainers/export-manifest.json (copy, pick or exclude it)`);
  if (hits.length > 1) fail(`upstream file ${name} is classified more than once: ${hits.map(h => h.join(':')).join(', ')}`);
  used.add(hits[0].join(':'));
  plan.push({name, mode: hits[0][0]});
}
for (const key of [...copy.keys()].map(k => `copy:${k}`).concat([...pick.keys()].map(k => `pick:${k}`), exclude.map(([p]) => `exclude:${p}`)))
  if (!used.has(key)) fail(`manifest entry ${key} matches no upstream file at ${commit.slice(0, 8)}; remove or fix it`);

const excludedModules = new Set(plan.filter(p => p.mode === 'exclude').map(p => p.name.replace(/\.ts$/, '')));
const renames = new Map(); // upstream module name -> exported module name
for (const [name, spec] of pick) if (spec.as) renames.set(name.replace(/\.ts$/, ''), spec.as.replace(/\.ts$/, ''));

// ---------------------------------------------------------------- symbol picking
const declaredNames = statement => {
  const names = [];
  const binding = node => {
    if (ts.isIdentifier(node)) names.push(node.text);
    else if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node))
      for (const e of node.elements) if (!ts.isOmittedExpression(e)) binding(e.name);
  };
  if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) binding(d.name);
  else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
    || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) names.push(statement.name.text);
  return names;
};
const referenced = node => {
  const out = new Set();
  const isName = n => {
    const p = n.parent;
    if (!p) return false;
    return (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isQualifiedName(p) && p.right === n)
      || ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)
        || ts.isMethodSignature(p) || ts.isEnumMember(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p)) && p.name === n)
      || (ts.isBindingElement(p) && p.propertyName === n) || (ts.isNamedTupleMember(p) && p.name === n);
  };
  const walk = n => { if (ts.isIdentifier(n) && !isName(n)) out.add(n.text); ts.forEachChild(n, walk); };
  walk(node);
  return out;
};
const moduleOf = statement => statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
  ? statement.moduleSpecifier.text.replace(/^\.\//, '').replace(/\.js$/, '') : null;
const isRelative = statement => statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith('./');

/** Keep only what `spec` asks for; kept statements are emitted byte-for-byte. */
function pickSymbols(name, text, spec) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const statements = [...file.statements];
  const kept = new Set();
  const isImport = s => ts.isImportDeclaration(s);
  const isReexport = s => ts.isExportDeclaration(s);
  const declarations = statements.filter(s => !isImport(s) && !isReexport(s));
  const byName = new Map();
  for (const s of declarations) for (const n of declaredNames(s)) byName.set(n, s);

  if (spec.keep) {
    for (const n of spec.keep) { if (!byName.has(n)) fail(`${name}: keep symbol ${n} not found upstream`); kept.add(byName.get(n)); }
  } else {
    const drop = new Set(spec.drop ?? []);
    for (const n of drop) if (!byName.has(n)) fail(`${name}: drop symbol ${n} not found upstream`);
    for (const s of declarations) if (!declaredNames(s).some(n => drop.has(n))) kept.add(s);
    // A statement declaring several names is dropped as a whole only when all are dropped.
    for (const s of declarations) { const names = declaredNames(s); if (names.some(n => drop.has(n)) && !names.every(n => drop.has(n))) fail(`${name}: statement declares ${names.join(',')} but only some are dropped`); }
  }
  if (!spec.keep) {
    // Unexported helpers used only by dropped code go with it.
    const exported = s => s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    for (let shrank = true; shrank;) {
      shrank = false;
      for (const s of [...kept]) {
        if (exported(s) || declaredNames(s).length === 0) continue;
        const names = declaredNames(s);
        const usedElsewhere = [...kept].some(o => o !== s && names.some(n => referenced(o).has(n)));
        if (!usedElsewhere) { kept.delete(s); shrank = true; }
      }
    }
  }
  // Closure: everything a kept statement references stays.
  for (let grew = true; grew;) {
    grew = false;
    for (const s of [...kept]) for (const id of referenced(s)) {
      const dep = byName.get(id);
      if (dep && !kept.has(dep)) {
        if (spec.drop?.includes(id)) fail(`${name}: dropped symbol ${id} is still used by kept code`);
        kept.add(dep); grew = true;
      }
    }
  }
  const live = new Set();
  for (const s of kept) for (const id of referenced(s)) live.add(id);
  if (!spec.keep) for (const s of statements) if (isReexport(s) && !s.moduleSpecifier) for (const id of referenced(s)) live.add(id);

  const printer = ts.createPrinter({newLine: ts.NewLineKind.LineFeed});
  const parts = [];
  const removedExports = [];
  for (const s of statements) {
    if (isImport(s)) {
      const clause = s.importClause;
      if (!clause) { parts.push(s.getFullText(file)); continue; }
      const mod = moduleOf(s);
      const names = [];
      if (clause.name) names.push(clause.name.text);
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) names.push(clause.namedBindings.name.text);
        else for (const e of clause.namedBindings.elements) names.push(e.name.text);
      }
      const liveNames = names.filter(n => live.has(n));
      if (liveNames.length === 0) {
        // Keep the module's place in the evaluation order: circular imports rely on it.
        if (!spec.keep && isRelative(s) && !excludedModules.has(mod) && !clause.isTypeOnly) parts.push(`\nimport ${s.moduleSpecifier.getText(file)};`);
        continue;
      }
      if (isRelative(s) && excludedModules.has(mod)) fail(`${name}: kept code still imports ${liveNames.join(',')} from excluded module ${mod}`);
      if (liveNames.length === names.length) { parts.push(s.getFullText(file)); continue; }
      const namedBindings = clause.namedBindings && ts.isNamedImports(clause.namedBindings)
        ? ts.factory.updateNamedImports(clause.namedBindings, clause.namedBindings.elements.filter(e => live.has(e.name.text))) : clause.namedBindings;
      const updated = ts.factory.updateImportDeclaration(s, s.modifiers,
        ts.factory.updateImportClause(clause, clause.isTypeOnly, clause.name && live.has(clause.name.text) ? clause.name : undefined, namedBindings),
        s.moduleSpecifier, s.attributes);
      parts.push('\n' + printer.printNode(ts.EmitHint.Unspecified, updated, file));
    } else if (isReexport(s)) {
      const mod = moduleOf(s);
      if (spec.keep) continue; // a picked file exports only its picked symbols
      if (isRelative(s) && excludedModules.has(mod)) { removedExports.push(mod); continue; }
      if (spec.dropReexports?.includes(mod)) { removedExports.push(mod); continue; }
      if (s.exportClause && ts.isNamedExports(s.exportClause) && spec.dropReexportedNames) {
        const dropNames = new Set(spec.dropReexportedNames);
        const elements = s.exportClause.elements.filter(e => !dropNames.has(e.name.text));
        if (elements.length !== s.exportClause.elements.length) {
          if (elements.length === 0) continue;
          const updated = ts.factory.updateExportDeclaration(s, s.modifiers, s.isTypeOnly, ts.factory.updateNamedExports(s.exportClause, elements), s.moduleSpecifier, s.attributes);
          parts.push('\n' + printer.printNode(ts.EmitHint.Unspecified, updated, file));
          continue;
        }
      }
      parts.push(s.getFullText(file));
    } else if (kept.has(s)) parts.push(s.getFullText(file));
  }
  for (const mod of spec.dropReexports ?? []) if (!removedExports.includes(mod)) fail(`${name}: dropReexports ${mod} matched no re-export`);
  return parts.join('').replace(/^\n+/, '') + '\n';
}

// ---------------------------------------------------------------- transforms
const BANNER = () => `// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.\n`;
function rewriteImports(text) {
  let out = text;
  for (const [from, to] of renames) out = out.split(`/${from}.js'`).join(`/${to}.js'`).split(`/${from}.js"`).join(`/${to}.js"`);
  return out;
}
const redactions = manifest.redactions.map(r => ({...r, regex: new RegExp(r.pattern, r.flags ?? 'g'), hits: 0}));
function redact(text) {
  let out = text;
  for (const r of redactions) out = out.replace(r.regex, (...m) => { r.hits++; return typeof r.replacement === 'string' ? r.replacement.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '') : ''; });
  return out;
}

const outputs = new Map(); // exported file name -> {from, mode, upstreamSha256, text}
for (const item of plan) {
  if (item.mode === 'exclude') continue;
  const raw = show(`${SRC}/${item.name}`);
  let text = raw.toString('utf8');
  let outName = item.name;
  if (item.mode === 'pick') {
    const spec = pick.get(item.name);
    text = pickSymbols(item.name, text, spec);
    if (spec.as) outName = spec.as;
  }
  text = redact(rewriteImports(text));
  if (outputs.has(outName)) fail(`two upstream files export to ${outName}`);
  outputs.set(outName, {mode: item.mode, upstreamSha256: sha256(raw), text: BANNER() + text});
}
// Upstream unit tests that exercise only exported modules travel with the core.
const PACKAGE_ROOT = SRC.replace(/\/src$/, '');
for (const path of Object.keys(manifest.copyTests ?? {})) {
  const raw = show(`${PACKAGE_ROOT}/${path}`);
  outputs.set(`../${path}`, {mode: 'copy', upstreamSha256: sha256(raw), text: BANNER() + redact(rewriteImports(raw.toString('utf8')))});
}
for (const r of redactions) if (r.hits === 0) fail(`redaction /${r.pattern}/ matched nothing; the upstream text changed, review it`);

// ---------------------------------------------------------------- boundary checks
const outNames = new Set([...outputs.keys()].filter(n => !n.startsWith('../')).map(n => n.replace(/\.ts$/, '')));
for (const [name, out] of outputs) {
  const importPattern = name.startsWith('../') ? /(?:from\s+|import\s*\(\s*)['"]\.\.\/src\/([\w-]+)\.js['"]/g : /(?:from\s+|import\s*\(\s*)['"]\.\/([\w-]+)\.js['"]/g;
  for (const m of out.text.matchAll(importPattern)) {
    if (excludedModules.has(m[1]) && !renames.has(m[1])) fail(`${name} imports excluded module ${m[1]}`);
    if (!outNames.has(m[1])) fail(`${name} imports ./${m[1]}.js, which is not exported`);
  }
  for (const term of manifest.forbidden) {
    const regex = new RegExp(term.pattern, term.flags ?? 'gi');
    const body = out.text.slice(out.text.indexOf('\n') + 1);
    const hit = regex.exec(body);
    if (hit) fail(`${name}: forbidden term /${term.pattern}/ (${term.reason}) at "…${body.slice(Math.max(0, hit.index - 40), hit.index + 60).replace(/\n/g, ' ')}…"`);
  }
}

// ---------------------------------------------------------------- wasm binding
const wasmDir = join(ROOT, 'core/wasm');
let sdkPackageSha256 = null;
const wasmFiles = new Map();
if (args['sdk-package']) {
  const tgz = readFileSync(resolve(args['sdk-package']));
  sdkPackageSha256 = sha256(tgz);
  const pin = JSON.parse(show(manifest.upstream.pin).toString('utf8'));
  if (pin.sdk_package_sha256 !== sdkPackageSha256) fail(`SDK package sha256 ${sdkPackageSha256} is not the one pinned upstream at ${commit.slice(0, 8)} (${pin.sdk_package_sha256})`);
  const tar = gunzipSync(tgz);
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim(), 8);
    if (name.startsWith('package/wasm/')) wasmFiles.set(name.slice('package/wasm/'.length), tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (wasmFiles.size === 0) fail('SDK package holds no wasm/ files');
} else {
  const lock = existsSync(join(ROOT, 'core/UPSTREAM.json')) ? JSON.parse(readFileSync(join(ROOT, 'core/UPSTREAM.json'), 'utf8')) : null;
  if (!lock) fail('no --sdk-package given and no existing core/UPSTREAM.json to keep the WASM binding from');
  sdkPackageSha256 = lock.sdkPackageSha256;
  for (const [name, digest] of Object.entries(lock.wasm)) {
    const bytes = readFileSync(join(wasmDir, name));
    if (sha256(bytes) !== digest) fail(`core/wasm/${name} differs from core/UPSTREAM.json`);
    wasmFiles.set(name, bytes);
  }
  console.warn('export-core: WASM binding kept from the existing lock; pass --sdk-package when upstream Rust or WASM sources changed');
}

// ---------------------------------------------------------------- write
rmSync(join(ROOT, 'core/src'), {recursive: true, force: true});
rmSync(join(ROOT, 'core/tests'), {recursive: true, force: true});
rmSync(wasmDir, {recursive: true, force: true});
mkdirSync(join(ROOT, 'core/src'), {recursive: true});
mkdirSync(wasmDir, {recursive: true});
const lock = {
  commit, sdkPackageSha256,
  note: 'Generated. core/ is exported from the upstream Magpi SDK at this commit; tools/check-core.mjs verifies every file against the hashes below.',
  files: {}, wasm: {},
};
for (const [name, out] of [...outputs].sort(([a], [b]) => a.localeCompare(b))) {
  const target = join(ROOT, 'core/src', name);
  mkdirSync(dirname(target), {recursive: true});
  writeFileSync(target, out.text);
  lock.files[name.startsWith('../') ? `core/${name.slice(3)}` : `core/src/${name}`] = {mode: out.mode, upstreamSha256: out.upstreamSha256, sha256: sha256(Buffer.from(out.text))};
}
for (const [name, bytes] of [...wasmFiles].sort(([a], [b]) => a.localeCompare(b))) {
  writeFileSync(join(wasmDir, name), bytes);
  lock.wasm[name] = sha256(bytes);
}
writeFileSync(join(ROOT, 'core/UPSTREAM.json'), JSON.stringify(lock, null, 2) + '\n');
const stale = readdirSync(join(ROOT, 'core/src')).filter(f => !outputs.has(f));
void 0;
if (stale.length) fail(`unexpected files in core/src: ${stale.join(', ')}`);
console.log(`export-core: ${outputs.size} source files (${plan.filter(p => p.mode === 'copy').length} copied, ${plan.filter(p => p.mode === 'pick').length} picked), ${plan.filter(p => p.mode === 'exclude').length} excluded, ${wasmFiles.size} wasm files, upstream ${commit.slice(0, 8)}`);
