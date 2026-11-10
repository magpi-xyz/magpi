/**
 * Plan every flow against live state and simulate it. Read-only: nothing is
 * signed or sent, so any wallet address works as the owner.
 *
 *   MAGPI_RPC_URL=...  MAGPI_POOL=<pool>  MAGPI_OWNER=<wallet>  [MAGPI_POSITION_ID=1] \
 *   [MAGPI_BASE_ATOMS=5000000] [MAGPI_QUOTE_ATOMS=1000000] \
 *   npx tsx examples/simulate-flows.ts
 *
 * Flows that need an existing position are skipped when the owner has none.
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {Magpi, poolPrice, type Plan} from '../src/index.js';
import {describePosition} from '../src/analytics/index.js';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Set ${name}`);
  return value;
};
const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));

const magpi = new Magpi(new Connection(env('MAGPI_RPC_URL'), 'confirmed'));
const pool = new PublicKey(env('MAGPI_POOL'));
const owner = new PublicKey(env('MAGPI_OWNER'));
const positionId = BigInt(env('MAGPI_POSITION_ID', '0'));
const baseAtoms = BigInt(env('MAGPI_BASE_ATOMS', '1000000'));
const quoteAtoms = BigInt(env('MAGPI_QUOTE_ATOMS', '1000000'));

let failures = 0;
async function run<T>(name: string, build: () => Promise<Plan<T>>, show: (plan: Plan<T>) => unknown = () => ({})) {
  try {
    const plan = await build();
    const simulation = await magpi.simulate(plan);
    if (!simulation.ok) failures++;
    console.log(json({
      flow: name, ok: simulation.ok, transactions: plan.transactions.length, bytes: plan.transactions[0].wireBytes, units: simulation.unitsConsumed,
      rent: plan.rent, ...(show(plan) as object), warnings: plan.warnings,
      ...(simulation.ok ? {} : {error: simulation.error, diagnostic: simulation.diagnostic, logs: simulation.logs.filter(line => /failed|Error|custom/i.test(line)).slice(-3)}),
    }));
  } catch (error) {
    failures++;
    console.log(json({flow: name, ok: false, planError: (error as Error).message}));
  }
}

const snapshot = await magpi.pool(pool);
console.log(json({
  pool: pool, slot: snapshot.slot, policy: snapshot.state.policy.kind, binStepBps: snapshot.state.step, activeBin: snapshot.state.active,
  price: poolPrice(snapshot), base: snapshot.base.mint, quote: snapshot.quote.mint, fundedPages: snapshot.funded.all, anchor: snapshot.anchor ? {venue: snapshot.anchor.venue, source: snapshot.anchor.source} : null,
}));

for (const sell of ['base', 'quote'] as const) {
  try {
    const q = await magpi.quote({pool, user: owner, sell, amountInAtoms: sell === 'base' ? baseAtoms : quoteAtoms});
    console.log(json({quote: `sell ${sell}`, in: q.amountInAtoms, out: q.amountOutAtoms, feeBps: q.effectiveFeeBps, price: q.price, binsCrossed: q.binsCrossed, anchor: q.anchor}));
  } catch (error) { console.log(json({quote: `sell ${sell}`, error: (error as Error).message})); }
}
await run('swap (sell base)', () => magpi.plan.swap({pool, user: owner, sell: 'base', amountInAtoms: baseAtoms}), p => ({out: p.preview.amountOutAtoms}));
await run('swap (sell quote)', () => magpi.plan.swap({pool, user: owner, sell: 'quote', amountInAtoms: quoteAtoms}), p => ({out: p.preview.amountOutAtoms}));
await run('openPosition (7 bins around the active bin)', () => magpi.plan.openPosition({pool, owner, range: {below: 3, above: 3}, maxBaseAtoms: baseAtoms, maxQuoteAtoms: quoteAtoms}),
  p => ({positionId: p.preview.positionId, range: p.preview.range, deposit: p.preview.deposit, rows: p.preview.positionRows}));

const {pool: withPosition, position} = await magpi.position({pool, owner, positionId});
if (!position) console.log(json({note: `owner has no position ${positionId} in this pool; position flows skipped`}));
else {
  console.log(json({position: describePosition(withPosition, position)}));
  await run('deposit (into held bins)', () => magpi.plan.deposit({pool, owner, positionId, maxBaseAtoms: baseAtoms, maxQuoteAtoms: quoteAtoms}), p => ({deposit: p.preview.deposit}));
  await run('recentre (same width, on the active bin)', () => magpi.plan.recentre({pool, owner, positionId}), p => ({from: p.preview.from, to: p.preview.to, moved: p.preview.moved, parked: p.preview.parked}));
  await run('recentre (curve, 5 below / 5 above, compound fees)', () => magpi.plan.recentre({pool, owner, positionId, range: {below: 5, above: 5}, shape: 'curve', compoundFees: true}), p => ({to: p.preview.to, rows: p.preview.positionRows}));
  await run('withdraw (10% of every bin)', () => magpi.plan.withdraw({pool, owner, positionId, percent: 10}), p => ({rowsAfter: p.preview.positionRowsAfter, before: p.preview.positionBefore}));
  await run('settleFees (claim)', () => magpi.plan.settleFees({pool, owner, positionId}), p => ({fees: p.preview.feesBefore, order: p.preview.order}));
  await run('settleFees (compound, then claim)', () => magpi.plan.settleFees({pool, owner, positionId, compound: true}), p => ({order: p.preview.order}));
  await run('exit (withdraw all, claim, close)', () => magpi.plan.exit({pool, owner, positionId}), p => ({value: p.preview.value, rentBack: p.preview.positionRentLamports}));
}
console.log(json({done: true, failures}));
process.exitCode = failures ? 1 : 0;
