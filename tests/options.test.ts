import test from 'node:test';
import assert from 'node:assert/strict';
import {Magpi, strategies} from '../src/index.js';
import {ACTIVE, OWNER, POSITION_ID, QUOTE, BASE, poolWithPosition} from './support/chain.js';
import {regimeAdaptivePreset} from '../core/src/market.js';

const unknown = (name: string, hint?: string) => (e: unknown) =>
  e instanceof TypeError && e.message.includes(`unknown option "${name}"`) && (hint === undefined || e.message.includes(`Did you mean "${hint}"`));

test('every flow refuses an option it does not know, and suggests the one meant', async () => {
  const {chain, pool} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const swap = {pool, user: OWNER, sell: 'quote' as const, amountInAtoms: 1_000n};
  await assert.rejects(magpi.quote({...swap, slipageBps: 10} as never), unknown('slipageBps', 'slippageBps'));
  await assert.rejects(magpi.plan.swap({...swap, minAmountOut: 1n} as never), unknown('minAmountOut', 'minAmountOutAtoms'));
  const open = {pool, owner: OWNER, range: {below: 1, above: 1}, maxBaseAtoms: 4_000n, maxQuoteAtoms: 4_000n};
  await assert.rejects(magpi.plan.openPosition({...open, maxBaseAtom: 1n} as never), unknown('maxBaseAtom', 'maxBaseAtoms'));
  await assert.rejects(magpi.plan.openPosition({...open, range: {below: 1, abovee: 1}} as never), unknown('abovee', 'above'));
  await assert.rejects(magpi.plan.openPosition({...open, range: {lowerPrice: 1, upperPrise: 2}} as never), unknown('upperPrise', 'upperPrice'));
  await assert.rejects(magpi.plan.openPosition({...open, range: {from: 1}} as never), /range must be/);
  await assert.rejects(magpi.plan.deposit({...target, maxBaseAtoms: 1n, maxQuoteAtoms: 1n, slipageBins: 2} as never), unknown('slipageBins', 'slippageBins'));
  await assert.rejects(magpi.plan.recentre({...target, center: {bin: ACTIVE}} as never), unknown('center', 'centre'));
  await assert.rejects(magpi.plan.recentre({...target, centre: {bin: ACTIVE, inverse: true}} as never), unknown('inverse'));
  await assert.rejects(magpi.plan.withdraw({...target, precent: 50} as never), unknown('precent', 'percent'));
  await assert.rejects(magpi.plan.settleFees({...target, compund: true} as never), unknown('compund', 'compound'));
  await assert.rejects(magpi.plan.exit({...target, minBase: 1n} as never), unknown('minBase', 'minBaseAtoms'));
  await assert.rejects(magpi.plan.syncActiveBin({pool, payer: OWNER, target: {bin: ACTIVE + 1, price: 1}} as never), unknown('price'));
  const create = {creator: OWNER, mintA: BASE, mintB: QUOTE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy: regimeAdaptivePreset(25), initialActiveBinId: 0};
  await assert.rejects(magpi.plan.createPool({...create, deposit: {range: {below: 1, above: 1}, maxAtomsA: 1n, maxQuoteAtoms: 1n}} as never), unknown('maxAtomsA'));
  await assert.rejects(magpi.plan.createPool({...create, initialPrice: {of: BASE, price: 1, inverse: true}, initialActiveBinId: undefined} as never), unknown('inverse'));
  await assert.rejects(magpi.position({...target, id: 1n} as never), unknown('id'));
  await assert.rejects(strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDrift: 3} as never), unknown('maxDrift', 'maxDriftBins'));
  await assert.rejects(magpi.plan.swap('pool' as never), /takes an object of options/);
  // Every known option, and an explicit undefined for one, is still accepted.
  const plan = await magpi.plan.openPosition({...open, shape: 'curve', slippageBins: undefined, payer: OWNER, microLamports: 1n});
  assert.equal(plan.transactions.length, 1);
});
