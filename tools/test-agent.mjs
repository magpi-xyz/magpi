// Exercise the same adapter a shell agent calls against the SDK's in-memory chain.
import assert from 'node:assert/strict';
import {Magpi} from '@magpi/sdk';
import {runAction,display} from '../bin/agent.mjs';
import {poolWithPosition, OWNER, QUOTE, POSITION_ID} from '../tests/support/chain.ts';

const fixture = poolWithPosition();
const client = new Magpi(fixture.chain.connection);
const common = {pool:fixture.pool.toBase58(),owner:OWNER.toBase58()};
const key = {...common,positionId:POSITION_ID.toString()};
const opening = await runAction(client,'openPosition',{...common,funding:[{mint:QUOTE.toBase58(),amount:'1.2'}]});
assert.equal(opening.preview.allocation.length,34);
assert.equal(opening.preview.deposit.baseAtoms,'0');
assert.equal(opening.shape,'spot');
assert.match(display(opening),/Funded bins  34/);
assert.equal(opening.feeMode,'regimeAdaptive');
const topUp = await runAction(client,'deposit',{...key,funding:[{mint:QUOTE.toBase58(),amount:'1.2'}]});
assert.equal(topUp.preview.positionId,key.positionId);
for (const [action,options,method] of [
  ['rebalance',{centre:{bin:-2413}},'recentre'],
  ['reshape',{shape:'curve'},'recentre'],
  ['withdraw',{percent:25},'withdraw'],
  ['close',{},'exit']
]) {
  const result = await runAction(client,action,{...key,...options});
  assert.equal(result.requestedAction,action);
  assert.equal(result.status,'PREVIEW / UNSIGNED');
  assert.equal(result.action,method);
}
await assert.rejects(runAction(client,'reshape',{...key,shape:'spot',range:{bins:[0]}}),/keepRange/);
await assert.rejects(runAction(client,'deposit',{...key,maxBaseAtoms:'0',funding:[]}),/funding alone/);
assert.equal((await runAction(client,'position',key)).positionId,POSITION_ID);
console.log('Agent funding, move, withdraw, close and inspection verified');
