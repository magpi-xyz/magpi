#!/usr/bin/env node
/**
 * The public API lock.
 *
 * Generates one report per stable entry point (`api/*.api.md`) with API
 * Extractor from the built declarations, and fails when:
 *   - a report differs from the committed one (run with `--update` to accept
 *     the change, then add a CHANGELOG line: see docs/stability.md);
 *   - a public signature uses a type that is not itself public;
 *   - a public symbol defined in this repository has no documentation.
 * `@magpi/sdk/core` gets a report too, for review only: it is generated from
 * upstream and is not covered by the compatibility policy.
 *
 * Needs `dist/` (run tools/build.mjs first).
 */
import {createRequire} from 'node:module';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {Extractor, ExtractorConfig} = require('@microsoft/api-extractor');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const update = process.argv.includes('--update');
const ENTRIES = [
  {name: 'sdk', entry: 'dist/src/index.d.ts', stable: true},
  {name: 'analytics', entry: 'dist/src/analytics/index.d.ts', stable: true},
  {name: 'strategies', entry: 'dist/src/strategies/index.d.ts', stable: true},
  {name: 'core', entry: 'dist/core/src/index.d.ts', stable: false},
];
// Messages that make a stable report fail. Undocumented symbols count only
// when they are defined here: generated core files are documented upstream.
const FAIL = new Set(['ae-forgotten-export', 'ae-undocumented', 'ae-incompatible-release-tags', 'ae-wrong-input-file-type']);

// The sub-entries (`./analytics`, `./strategies`) use types the root entry exports; that is fine.
const rootExports = new Set();
let failed = false;
const temp = join(root, 'node_modules/.cache/api-report');
mkdirSync(temp, {recursive: true});
for (const {name, entry, stable} of ENTRIES) {
  if (!existsSync(join(root, entry))) { console.error(`missing ${entry}: run tools/build.mjs first`); process.exit(1); }
  const problems = [];
  const config = ExtractorConfig.prepare({
    configObject: {
      projectFolder: root, mainEntryPointFilePath: join(root, entry), newlineKind: 'lf',
      compiler: {tsconfigFilePath: join(root, 'tsconfig.json')},
      apiReport: {enabled: true, reportFolder: join(root, 'api'), reportTempFolder: temp, reportFileName: name},
      docModel: {enabled: false}, dtsRollup: {enabled: false}, tsdocMetadata: {enabled: false},
      messages: {
        compilerMessageReporting: {default: {logLevel: 'warning'}},
        extractorMessageReporting: {default: {logLevel: 'warning'}, 'ae-missing-release-tag': {logLevel: 'none'}},
        tsdocMessageReporting: {default: {logLevel: 'none'}},
      },
    },
    configObjectFullPath: join(root, 'api-extractor.json'), packageJsonFullPath: join(root, 'package.json'),
  });
  const result = Extractor.invoke(config, {
    localBuild: update, showVerboseMessages: false,
    messageCallback: message => {
      message.handled = true;
      if (message.logLevel === 'none' || message.messageId.startsWith('console-')) return;
      const ours = !String(message.sourceFilePath ?? '').includes('/dist/core/');
      const symbol = /The symbol "([^"]+)"/.exec(message.text)?.[1];
      if (name !== 'sdk' && message.messageId === 'ae-forgotten-export' && symbol && rootExports.has(symbol)) return;
      if (stable && FAIL.has(message.messageId) && (message.messageId !== 'ae-undocumented' || ours)) problems.push(`${message.messageId}: ${message.text} (${String(message.sourceFilePath ?? '').replace(root + '/', '')}:${message.sourceFileLine ?? ''})`);
    },
  });
  if (name === 'sdk') for (const match of readFileSync(join(temp, 'sdk.api.md'), 'utf8').matchAll(/^export (?:declare )?(?:abstract )?(?:class|function|const|type|interface|namespace) (\w+)/gm)) rootExports.add(match[1]);
  if (name === 'sdk') for (const match of readFileSync(join(temp, 'sdk.api.md'), 'utf8').matchAll(/^export \{([^}]*)\}/gm)) for (const n of match[1].split(',')) rootExports.add(n.trim().split(/\s+as\s+/).pop());
  if (!result.apiReportChanged) console.log(`api/${name}.api.md unchanged`);
  else if (update) console.log(`api/${name}.api.md updated`);
  else { console.error(`api/${name}.api.md differs from the public interface. Review the change against docs/stability.md, run \`npm run api:update\`, and add a CHANGELOG line.`); failed = true; }
  for (const problem of problems) console.error(`  ${problem}`);
  if (problems.length) failed = true;
}
// API Extractor only writes the report itself in local mode; make sure `--update` leaves it committed-ready.
if (update) for (const {name} of ENTRIES) { const from = join(temp, `${name}.api.md`); if (existsSync(from)) writeFileSync(join(root, 'api', `${name}.api.md`), readFileSync(from)); }
if (failed) process.exit(1);
console.log('public API matches api/*.api.md');
