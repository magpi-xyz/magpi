/** Swaps on a pool with liquidity on several pages: which pages are read, which the transaction carries, and what failures say. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {PROGRAM_ID} from '../core/src/index.js';
import {quoteSnapshot} from '../core/src/market.js';
import {MagpiPlanError, binPrice, strategies} from '../src/index.js';
import {resolveRange} from './support/internal.js';
import {spreadFixture} from './support/spread.js';

const span = (a: number, b: number) => Array.from({length: b - a + 1}, (_, i) => a + i);
// Asks on pages -10, -9 and -7; bids on pages -10, -11 and -12. The active bin (-2451) is on page -10.
const SPREAD = [{positionId: 1n, targets: [-3000, -2562, -2561, -2452, ...span(-2450, -2445), -2306, -2305, ...span(-2304, -2300), ...span(-1792, -1790)]}];

test('a swap carries the pages it crosses and one more, and its quote equals the quote over every page', async () => {
  const {magpi, pool, owner, pageOf} = await spreadFixture(SPREAD);
  const full = await magpi.pool(pool, {pages: {swap: 'buyBase'}});
  assert.deepEqual([...full.pages.keys()], [-10, -9, -7]);
  const carried = async (sell: 'base' | 'quote', amountInAtoms: bigint) => {
    const plan = await magpi.plan.swap({pool, user: owner, sell, amountInAtoms});
    const swap = plan.transactions[0].instructions.find(ix => ix.programId.equals(PROGRAM_ID))!;
    return {plan, pages: swap.keys.slice(10).map(key => pageOf(key.pubkey))};
  };
  // Ends on the active page: that page and the next funded one above it, never the far page.
  const small = await carried('quote', 1_000_000n);
  assert.deepEqual(small.pages, [-10, -9]); assert.equal(Math.floor(small.plan.preview.activeBinAfter / 256), -10);
  const everyPage = quoteSnapshot({...full.context, buyBase: true, input: small.plan.preview.amountInAtoms, minAmountOut: 0n});
  assert.equal(small.plan.preview.amountOutAtoms, everyPage.amountOut); assert.equal(small.plan.preview.activeBinAfter, everyPage.activeId);
  // Large enough to end on page -9: all three are carried (the crossed two and the next).
  const large = await carried('quote', 40_000_000n);
  assert.equal(Math.floor(large.plan.preview.activeBinAfter / 256), -9); assert.deepEqual(large.pages, [-10, -9, -7]);
  // Selling walks down through the bids: the active page and the next one below.
  const sell = await carried('base', 50_000n);
  assert.deepEqual(sell.pages, [-11, -10]);
  // If liquidity near the end is taken before the swap lands, the carried pages still let it continue.
  const stressed = quoteSnapshot({...full.context, pages: full.context.pages.filter(page => small.pages.includes(page.data.readInt16LE(40))), buyBase: true, input: 30_000_000n, minAmountOut: 0n});
  assert.ok(stressed.amountOut > 0n);
});

test('swap refusals are errors with a code and a next step, never bare strings', async () => {
  const {magpi, pool, owner} = await spreadFixture(SPREAD);
  const quote = await magpi.quote({pool, user: owner, sell: 'quote', amountInAtoms: 1_000_000n});
  await assert.rejects(magpi.plan.swap({pool, user: owner, sell: 'quote', amountInAtoms: 1_000_000n, minAmountOutAtoms: quote.amountOutAtoms + 1n}),
    (e: unknown) => e instanceof MagpiPlanError && e.code === 'CallerLimit' && /minAmountOutAtoms is above what the pool pays/.test(e.message));
  // More than every ask in the pool can fill.
  await assert.rejects(magpi.quote({pool, user: owner, sell: 'quote', amountInAtoms: 10n ** 15n}),
    (e: unknown) => e instanceof MagpiPlanError && e.code === 'Exhausted' && /smaller amount/.test(e.message));
});

test('only the nearest pages are read for a quote; a larger swap reads further once', async () => {
  // Asks on 12 pages above the price: more than the first read takes.
  const {chain, magpi, pool, owner} = await spreadFixture([{positionId: 1n, targets: [-2452, ...span(0, 11).map(i => -2400 + 256 * i)]}]);
  const everything = await magpi.pool(pool, {pages: {swap: 'buyBase'}});
  assert.equal(everything.pages.size, 12);
  chain.calls = 0;
  const near = await magpi.quote({pool, user: owner, sell: 'quote', amountInAtoms: 1_000n});
  const reads = chain.calls;
  assert.ok(near.amountOutAtoms > 0n);
  // An amount that runs past the nearest eight pages is quoted after one wider read, with the same result as quoting over all pages.
  // The smallest amount on a coarse ladder whose fill ends beyond the eighth page (amounts the pool refuses are skipped).
  const endsAt = (input: bigint) => { try { return quoteSnapshot({...everything.context, buyBase: true, input, minAmountOut: 0n}).activeId; } catch { return null; } };
  let big = 0n;
  for (let amount = 100_000n; amount < 10n ** 13n && !big; amount = (amount * 5n) / 4n) { const end = endsAt(amount); if (end !== null && end >= -2400 + 256 * 9) big = amount; }
  assert.ok(big > 0n, 'an amount that ends beyond the eighth page exists');
  chain.calls = 0;
  const far = await magpi.quote({pool, user: owner, sell: 'quote', amountInAtoms: big});
  assert.ok(chain.calls > reads, 'a second, wider read');
  assert.equal(far.amountOutAtoms, quoteSnapshot({...everything.context, buyBase: true, input: far.amountInAtoms, minAmountOut: 0n}).amountOut);
  assert.ok(Math.floor(far.activeBinAfter / 256) > Math.floor(everything.state.active / 256) + 7);
});

test('displayed prices round-trip as numbers and as strings; the example strategy refuses an untrusted pool price', async () => {
  const {magpi, pool, owner, active} = await spreadFixture(SPREAD);
  const snapshot = await magpi.pool(pool, {pages: 'none'});
  const low = binPrice(snapshot, active - 5), high = binPrice(snapshot, active + 5);
  assert.equal(resolveRange({lowerPrice: low, upperPrice: high}, snapshot.state, snapshot).length, 11);
  assert.equal(resolveRange({lowerPrice: String(low), upperPrice: String(high)}, snapshot.state, snapshot).length, 11);
  const target = {pool, owner, positionId: 1n};
  // The position is far out of line with a reference price 300 bins away: the strategy holds instead of re-laying around the pool's price.
  const held = await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: 0, reference: {price: binPrice(snapshot, active + 300), maxDeviationBins: 20}});
  assert.equal(held.action, 'hold'); assert.match(held.reason, /not trusted/);
  const acted = await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: 0, reference: {price: binPrice(snapshot, active + 3), maxDeviationBins: 20}, width: {below: 5, above: 5}});
  assert.equal(acted.action, 'act');
});
