import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeInstruction, shapeTargetWeights} from '../core/src/market.js';
import {Magpi, shapes, type LiquidityShape} from '../src/index.js';
import {ACTIVE, OWNER, POSITION_ID, poolWithPosition} from './support/chain.js';

const bins = [ACTIVE - 2, ACTIVE - 1, ACTIVE, ACTIVE + 1, ACTIVE + 2];

test('the built-in shapes are LiquidityShape objects and match the program SDK exactly', () => {
  for (const [shape, ordinal] of [[shapes.spot, 0], [shapes.curve, 1], [shapes.bidAsk, 2]] as const) {
    assert.deepEqual(shapes.shapeWeights(shape, bins, ACTIVE), shapeTargetWeights(ordinal, bins, ACTIVE), shape.name);
    assert.ok(shape.description.length > 0);
  }
});

test('a contributed shape plugs into every flow that places liquidity, by object, and is checked', async () => {
  // Heavier on the side above the price: a made-up shape for the test.
  const tilt: LiquidityShape = {name: 'tilt-up', description: 'More value above the centre.', weights: (ids, centre) => ids.map(id => ({id, weight: id > centre ? 3 : 1}))};
  const {chain, pool} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const open = await magpi.plan.openPosition({pool, owner: OWNER, range: {below: 2, above: 2}, shape: tilt, maxBaseAtoms: 40_000n, maxQuoteAtoms: 40_000n});
  const spot = await magpi.plan.openPosition({pool, owner: OWNER, range: {below: 2, above: 2}, maxBaseAtoms: 40_000n, maxQuoteAtoms: 40_000n});
  const deposit = (plan: typeof open) => plan.transactions[0].instructions.find(ix => decodeInstruction(ix.data).name === 'add_liquidity')!.data.toString('hex');
  assert.notEqual(deposit(open), deposit(spot), 'the shape reaches the deposit instruction');
  // The same shape by name and by object gives the same plan.
  const byName = await magpi.plan.recentre({...target, range: {below: 2, above: 2}, shape: 'curve'});
  const byObject = await magpi.plan.recentre({...target, range: {below: 2, above: 2}, shape: shapes.curve});
  assert.deepEqual(byObject.transactions[0].instructions.map(ix => ix.data.toString('hex')), byName.transactions[0].instructions.map(ix => ix.data.toString('hex')));
  const tilted = await magpi.plan.recentre({...target, range: {below: 2, above: 2}, shape: tilt});
  assert.notDeepEqual(tilted.transactions[0].instructions.map(ix => ix.data.toString('hex')), byName.transactions[0].instructions.map(ix => ix.data.toString('hex')));
  // A shape that breaks the rules is refused with its name.
  const broken: LiquidityShape = {name: 'broken', description: '', weights: ids => ids.map(id => ({id, weight: 0}))};
  await assert.rejects(magpi.plan.recentre({...target, range: {below: 2, above: 2}, shape: broken}), /Shape broken returned weight 0/);
  const partial: LiquidityShape = {name: 'partial', description: '', weights: ids => ids.slice(1).map(id => ({id, weight: 1}))};
  await assert.rejects(magpi.plan.openPosition({pool, owner: OWNER, range: {below: 2, above: 2}, shape: partial, maxBaseAtoms: 1n, maxQuoteAtoms: 1n}), /exactly one weight per bin/);
  await assert.rejects(magpi.plan.recentre({...target, shape: 'zigzag' as never}), /Unknown shape zigzag/);
});

test('a re-range centre can be given as an exact price ratio, like every other price input', async () => {
  const {chain, pool} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const snapshot = await magpi.pool(pool);
  const {binPriceRatio} = await import('../src/index.js');
  const exact = await magpi.plan.recentre({...target, centre: {price: binPriceRatio(snapshot, ACTIVE + 3)}, range: {below: 1, above: 1}});
  assert.deepEqual([exact.preview.to!.lowerBin, exact.preview.to!.upperBin], [ACTIVE + 2, ACTIVE + 4]);
});
