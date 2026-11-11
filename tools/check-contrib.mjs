#!/usr/bin/env node
/**
 * Keeps contributions in shape:
 * - every folder in contrib/<kind>/ has index.ts, README.md and <name>.test.ts,
 *   and imports the SDK only through its public entry (src/index.js);
 * - every strategy, shape and analytics view the package exports is listed in
 *   docs/extensions.md and named by at least one test.
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const read = path => readFileSync(join(root, path), 'utf8');
const walk = dir => readdirSync(join(root, dir)).flatMap(name => statSync(join(root, dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]);

for (const kind of ['strategies', 'shapes', 'analytics']) {
  for (const name of readdirSync(join(root, 'contrib', kind))) {
    const dir = join('contrib', kind, name);
    if (!statSync(join(root, dir)).isDirectory()) continue;
    for (const file of ['index.ts', 'README.md', `${name}.test.ts`]) if (!existsSync(join(root, dir, file))) problems.push(`${dir} needs ${file}`);
    for (const file of walk(dir).filter(f => f.endsWith('.ts'))) {
      for (const [, spec] of read(file).matchAll(/from\s+'([^']+)'/g)) {
        if (!spec.startsWith('.')) continue;
        const target = resolve(root, dirname(file), spec);
        const allowed = target === join(root, 'src/index.js') || target.startsWith(join(root, dir)) || target.startsWith(join(root, 'tests/support'));
        if (!allowed) problems.push(`${file} imports ${spec}: contributions use the public entry (src/index.js) only`);
      }
    }
  }
}

// Exported building blocks: the framework files are not entries of the catalogue.
const FRAMEWORK = new Set(['strategy.ts', 'shape.ts', 'index.ts']);
const catalogue = existsSync(join(root, 'docs/extensions.md')) ? read('docs/extensions.md') : '';
const tests = walk('tests').concat(existsSync(join(root, 'contrib')) ? walk('contrib') : []).filter(f => f.endsWith('.test.ts')).map(read).join('\n');
for (const kind of ['strategies', 'shapes', 'analytics']) {
  for (const file of readdirSync(join(root, 'src', kind)).filter(f => f.endsWith('.ts') && !FRAMEWORK.has(f))) {
    for (const [, name] of read(join('src', kind, file)).matchAll(/^export (?:const|function|async function) (\w+)/gm)) {
      if (!catalogue.includes(`\`${name}\``)) problems.push(`src/${kind}/${file}: ${name} is not listed in docs/extensions.md`);
      if (!new RegExp(`\\b${name}\\b`).test(tests)) problems.push(`src/${kind}/${file}: no test names ${name}`);
    }
  }
}

if (problems.length) { for (const p of problems) console.error(p); process.exit(1); }
console.log('contributions check passed');
