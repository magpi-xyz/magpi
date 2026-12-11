#!/usr/bin/env node
/**
 * Tests the package as a consumer gets it: builds, packs the tarball, unpacks
 * it into a separate project and imports it under plain Node ESM through the
 * package's own `exports` map. The consumer replays a recorded mainnet pool
 * and checks a quote, which exercises the bundled WASM binding.
 */
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [join(root, 'tools/build.mjs')], {stdio: 'inherit'});
execFileSync(process.execPath, [join(root, 'tools/check-boundary.mjs'), '--dist'], {stdio: 'inherit'});
execFileSync(process.execPath, ['--import','tsx','tools/test-agent.mjs'], {cwd:root,stdio:'inherit'});
const work = mkdtempSync(join(tmpdir(), 'magpi-sdk-package-'));
try {
  execFileSync('npm', ['pack', '--silent', '--pack-destination', work], {cwd: root, stdio: ['ignore', 'pipe', 'inherit']});
  const tarball = readdirSync(work).find(name => name.endsWith('.tgz'));
  const consumer = join(work, 'consumer');
  mkdirSync(join(consumer, 'node_modules/@magpi/sdk'), {recursive: true});
  execFileSync('tar', ['-xzf', join(work, tarball), '-C', join(consumer, 'node_modules/@magpi/sdk'), '--strip-components=1']);
  // The package's own dependencies, as an install would place them.
  symlinkSync(join(root, 'node_modules/@solana'), join(consumer, 'node_modules/@solana'), 'dir');
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({name: 'consumer', private: true, type: 'module'}));
  writeFileSync(join(consumer, 'check.mjs'), `
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {runAction, planners} from './node_modules/@magpi/sdk/bin/agent.mjs';
import {Magpi, binPrice, describePosition, analytics, strategies} from '@magpi/sdk';
import {quoteSnapshot, planOpenPosition, decodeMarket} from '@magpi/sdk/core';
import {recentreOnDrift} from '@magpi/sdk/strategies';
import {describePosition as viaSubpath} from '@magpi/sdk/analytics';
assert.equal(typeof quoteSnapshot, 'function'); assert.equal(typeof planOpenPosition, 'function'); assert.equal(typeof decodeMarket, 'function');
// Only the documented entry points resolve.
for (const hidden of ['@magpi/sdk/client', '@magpi/sdk/core/state', '@magpi/sdk/src/client/plan.js']) await assert.rejects(import(hidden), {code: 'ERR_PACKAGE_PATH_NOT_EXPORTED'}, hidden);
assert.equal(strategies.recentreOnDrift, recentreOnDrift); assert.equal(analytics.describePosition, describePosition); assert.equal(viaSubpath, describePosition);
const fixture = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const chain = {async getMultipleAccountsInfoAndContext(keys) {
  return {context: {slot: fixture.recordedSlot}, value: keys.map(key => { const a = fixture.accounts[key.toBase58()]; return a ? {owner: new PublicKey(a.owner), data: Buffer.from(a.data, 'base64'), lamports: Number(a.lamports), executable: a.executable} : null; })};
}};
const magpi = new Magpi(chain);
const quote = await magpi.quote({pool: new PublicKey(fixture.pool), user: new PublicKey(fixture.owner), sell: 'quote', amountInAtoms: BigInt(fixture.swaps.quote.amountInAtoms)});
assert.equal(quote.amountOutAtoms.toString(), fixture.swaps.quote.receivedAtoms);
const quoteRequest = {pool:fixture.pool,user:fixture.owner,sell:'quote',amountInAtoms:fixture.swaps.quote.amountInAtoms};
const agentQuote = await runAction(magpi,'quote',quoteRequest);
assert.equal(agentQuote.amountOutAtoms,quote.amountOutAtoms);
assert.deepEqual(planners.slice().sort(),Object.keys(magpi.plan).sort());
await assert.rejects(runAction(magpi,'swap',{...quoteRequest,amountInAtoms:1}),/integer string/);
await assert.rejects(runAction(magpi,'constructor',{}),/Unknown action/);
const preview = await runAction(magpi,'swap',quoteRequest);
assert.equal(preview.status,'PREVIEW / UNSIGNED');
assert.equal(preview.preview.minAmountOutAtoms, agentQuote.minAmountOutAtoms.toString());
assert.equal(preview.networkFeeLamports,null);
const pool = await magpi.pool(new PublicKey(fixture.pool));
assert.ok(binPrice(pool, pool.state.active) > 0);
console.log('package import, subpaths and bundled WASM verified: quote', quote.amountOutAtoms.toString());
`);
  const installed = join(consumer,'node_modules/@magpi/sdk');
  const help = execFileSync(join(installed,'bin/magpi.mjs'),['--help'],{cwd:consumer,encoding:'utf8'});
  if (!help.includes('reshape') || !help.includes('createPool')) throw new Error('CLI actions missing');
  execFileSync(process.execPath, ['check.mjs', join(root, 'tests/fixtures/anchor-adaptive-raydium-cpmm.json')], {cwd: consumer, stdio: 'inherit'});
} finally {
  rmSync(work, {recursive: true, force: true});
}
