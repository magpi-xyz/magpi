import test from 'node:test';
import assert from 'node:assert/strict';
import {Magpi} from '../src/index.js';
import {openingBins} from '../src/client/liquidity.js';
import {OWNER, ACTIVE, POSITION_ID, poolWithPosition} from './support/chain.js';
import {decodeMarket} from '../core/src/state.js';
import {MemoryChain} from './support/chain.js';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';

test('opening widths follow the resolved fee mode and funding side', async () => {
  const {chain,pool} = poolWithPosition();
  const client = new Magpi(chain.connection);
  const snapshot = await client.pool(pool);
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/anchor-adaptive-raydium-cpmm.json',import.meta.url),'utf8'));
  const anchor = decodeMarket(MemoryChain.fromFixture(fixture).get(new PublicKey(fixture.pool))!);
  for (const [state,single,both] of [[snapshot.state,34,69],[anchor,5,10]] as const) {
    for (const [base,quote] of [[1n,0n],[0n,1n],[1n,1n]]) {
      const bins = openingBins(state,base,quote,'default');
      assert.equal(bins.length,base && quote ? both : single);
      assert.equal(new Set(bins).size,bins.length);
      if (!quote) assert.ok(bins.every(bin => bin > state.active));
      if (!base) assert.ok(bins.every(bin => bin < state.active));
      if (both === 10) assert.ok(!bins.includes(state.active));
    }
  }
  const plan = await client.plan.openPosition({pool,owner:OWNER,maxBaseAtoms:1_000_000n,maxQuoteAtoms:0n,range:{fundedBins:'default'}});
  assert.equal(plan.preview.allocation.length,34);
  assert.ok(plan.preview.allocation.every(row => row.bin > ACTIVE && row.quoteAtoms === 0n));
  assert.equal(plan.preview.allocation.reduce((n,r) => n + r.baseAtoms,0n),plan.preview.deposit.baseAtoms);
});

test('reshaping preserves the held range and refuses a competing target', async () => {
  const {chain,pool,bins} = poolWithPosition();
  const client = new Magpi(chain.connection);
  const args = {pool,owner:OWNER,positionId:POSITION_ID,keepRange:true,shape:'curve' as const};
  const plan = await client.plan.recentre(args);
  assert.equal(plan.preview.requested?.lowerBin,bins[0]);
  assert.equal(plan.preview.requested?.upperBin,bins.at(-1));
  await assert.rejects(client.plan.recentre({...args,centre:{bin:ACTIVE+1}}),/keepRange/);
});
