// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {claimInstruction,claimSwapFeeSide,claimPages} from '../src/claims.js';
import {pageAddress} from '../src/market.js';
import {buildMagpiInstruction,decodeInstruction} from '../src/market.js';
const k=new PublicKey(new Uint8Array(32).fill(1));
const accounts={owner:k,pool:k,base_vault:k,quote_vault:k,user_base_token_account:k,user_quote_token_account:k,base_token_program:k,quote_token_program:k,position:k,};
test('claim encodes selected bins and per-asset maxima without receipt minima',()=>{
 const ALL=(1n<<64n)-1n;
 for(const [side,maxima] of [[undefined,[ALL,ALL]],['both',[ALL,ALL]],['base',[ALL,0n]],['quote',[0n,ALL]]] as const){
  const ix=claimInstruction({accounts,ids:[-1,2],side});
  const decoded=decodeInstruction(ix.data);
  assert.equal(ix.data.length,8+4+8+16);
  assert.deepEqual(Object.keys(decoded.args),['bin_ids','max_base_amount','max_quote_amount']);
  assert.equal(decoded.args.max_base_amount,maxima[0]);assert.equal(decoded.args.max_quote_amount,maxima[1]);
  assert.deepEqual(claimInstruction({accounts,ids:[-1,2],maximumBase:maxima[0],maximumQuote:maxima[1]}),ix);
  assert.deepEqual(ix.keys.slice(3,7).map(k=>k.isWritable),[maxima[0]!==0n,maxima[1]!==0n,maxima[0]!==0n,maxima[1]!==0n]);
 }
 const partial=claimInstruction({accounts,ids:[],maximumBase:7n,maximumQuote:9n});
 assert.equal(partial.data.readBigUInt64LE(partial.data.length-16),7n);assert.equal(partial.data.readBigUInt64LE(partial.data.length-8),9n);
 assert.throws(()=>claimInstruction({accounts,ids:[],side:'base',maximumBase:1n}),/not both/);
 for(const bad of [-1n,1n<<64n,1])assert.throws(()=>claimInstruction({accounts,ids:[],maximumBase:bad as bigint}));
});
test('legacy receipt minima fail closed rather than being silently discarded',()=>{
 for(const name of ['minimumNetBase','minimumNetQuote','minimumNet','min_base_amount','min_quote_amount']){
  for(const value of [undefined,0n,1n]){
   assert.throws(()=>claimInstruction({accounts,ids:[],[name]:value}),/no longer supported/);
   assert.throws(()=>claimSwapFeeSide({accounts,ids:[],base:true,[name]:value}),/no longer supported/);
  }
 }
 for(const name of ['min_base_amount','min_quote_amount']){
  assert.throws(()=>buildMagpiInstruction('claim_swap_fee',accounts,{ids:[],max_base_amount:7n,max_quote_amount:9n,[name]:0n}),/Claim receipt minima/);
  assert.throws(()=>buildMagpiInstruction('claim_swap_fee_unbounded',accounts,{ids:[],[name]:0n}),/Claim receipt minima/);
 }
});
test('claim side selection rejects unknown variants and malformed IDs',()=>{
 assert.throws(()=>claimInstruction({accounts,ids:[1,1]}));
 assert.throws(()=>claimInstruction({accounts,ids:[],side:'toString' as 'base'}));
 assert.throws(()=>buildMagpiInstruction('claim_swap_fee',accounts,{ids:[],side:'Neither'}),/Retired parameter side/);
 assert.throws(()=>claimSwapFeeSide({accounts,ids:[],base:undefined as unknown as boolean}));
});
test('single-asset claim is the ordinary claim with one side selected',()=>{
 for(const base of [true,false]){
  const ix=claimSwapFeeSide({accounts,ids:[-1,2],base,remainingAccounts:[{pubkey:k,isSigner:false,isWritable:true}]});
  // 11 fixed accounts, the caller's token context, then the two pages of bins -1 and 2.
  assert.equal(ix.keys.length,14);
  assert.equal(ix.keys[1].isWritable,true);
  assert.equal(ix.keys[0].isSigner,true);
  assert.equal(ix.keys[11].isWritable,true);
  assert.deepEqual(ix.keys.slice(12).map(a=>a.pubkey.toBase58()),[pageAddress(k,-1),pageAddress(k,0)].map(a=>a.toBase58()));
  assert.deepEqual(ix.data,claimInstruction({accounts,ids:[-1,2],side:base?'base':'quote'}).data);
 }
 assert.throws(()=>claimSwapFeeSide({accounts,ids:[2,2],base:true}));
});
test('ordinary and single-asset claims accept position capacity, not a historical 256-ID limit',()=>{
 const ids=Array.from({length:2048},(_,i)=>i);
 assert.doesNotThrow(()=>claimInstruction({accounts,ids}));
 assert.doesNotThrow(()=>claimSwapFeeSide({accounts,ids,base:true}));
 assert.throws(()=>claimInstruction({accounts,ids:[...ids,2048]}));
 assert.throws(()=>claimSwapFeeSide({accounts,ids:[...ids,2048],base:true}));
});

test('compact selection preserves exact IDs and caller limits without exposing wire bytes',async()=>{
 const {encodeBinIds}=await import('../src/market.js');
 assert.deepEqual([...encodeBinIds([])],[]);
 assert.deepEqual([...encodeBinIds([-1,2])],[1,2,0,255,255,255,255,3]);
 assert.deepEqual([...encodeBinIds([-1,2,9])],[0,3,0,255,255,255,255,3,7]);
 assert.deepEqual([...encodeBinIds([-2147483648,2147483647])],[1,2,0,0,0,0,128,255,255,255,255,15]);
 for(const n of [8,64,512,1024,2048])assert.equal(encodeBinIds(Array.from({length:n},(_,i)=>i)).length,8);
 for(const ids of [[1,1],[2,1],[2147483648],[-2147483649],[0.5]])assert.throws(()=>encodeBinIds(ids));
 const args={ids:[-1,2],max_base_amount:7n,max_quote_amount:9n};
 const typed=buildMagpiInstruction('claim_swap_fee',accounts,args);
 const raw=buildMagpiInstruction('claim_swap_fee',accounts,{bin_ids:encodeBinIds(args.ids),max_base_amount:7n,max_quote_amount:9n});
 assert.deepEqual(typed.data,raw.data);
 assert.throws(()=>buildMagpiInstruction('claim_swap_fee',accounts,{...args,bin_ids:encodeBinIds(args.ids)}));
});

test('compact claim decoder checks sparse and full-width encoding',async()=>{
 const {encodeBinIds,decodeBinIds}=await import('../src/market.js');
 for(const ids of [[],[-2147483648,2147483647],[-9,-2,0,55],Array.from({length:2048},(_,i)=>i*4)])assert.deepEqual(decodeBinIds(encodeBinIds(ids)),ids);
 for(const bytes of [[0,0,0],[1,1,0,0,0,0,0,1],[1,2,0,0,0,0,0,0],[0,2,0,0,0,0,0,128,0],[1,2,0,255,255,255,127,1]])assert.throws(()=>decodeBinIds(Buffer.from(bytes)));
});

test('native builders narrow non-moving tokens and preserve signers and hook privileges',()=>{
 const distinct=Object.fromEntries(Object.keys(accounts).map((name,i)=>[name,new PublicKey(new Uint8Array(32).fill(i+1))]));
 const hook={pubkey:new PublicKey(new Uint8Array(32).fill(99)),isSigner:true,isWritable:true};
 const check=(name:Parameters<typeof buildMagpiInstruction>[0],args:Record<string,unknown>,expected:boolean[])=>{
  const ix=buildMagpiInstruction(name,distinct,args,[hook]);
  assert.deepEqual(ix.keys.slice(3,7).map(k=>k.isWritable),expected);
  assert.equal(ix.keys[1].isWritable,true);
  assert.equal(ix.keys[0].isSigner,true);assert.equal(ix.keys[0].isWritable,false);
  assert.deepEqual(ix.keys.at(-1),hook);
 };
 for(const base of [0n,1n])for(const quote of [0n,1n]){
  check('claim_swap_fee',{ids:[],max_base_amount:base,max_quote_amount:quote},[base!==0n,quote!==0n,base!==0n,quote!==0n]);
  check('add_liquidity',{args:{expected_active_bin_id:0,max_active_bin_slippage:0,max_base_amount:base,max_quote_amount:quote,target_bins:[{id:0,weight:1}]}},[base!==0n,quote!==0n,base!==0n,quote!==0n]);
 }
 check('remove_liquidity',{removal_bins:[{id:0,shares:1n}],principal_credit_base:0n,principal_credit_quote:0n,min_base_amount:0n,min_quote_amount:0n},[true,true,true,true]);
 check('remove_liquidity',{removal_bins:[],principal_credit_base:(1n<<64n)-1n,principal_credit_quote:0n,min_base_amount:0n,min_quote_amount:0n},[true,true,true,true]);
});

test('published IDL retains conservative defaults for generic transfer clients',async()=>{
 const {MAGPI_IDL}=await import('../src/idl.js');
 for(const name of ['add_liquidity','remove_liquidity','move_liquidity','claim_swap_fee','collect_protocol_fees']){
  const ix=MAGPI_IDL.instructions.find(i=>i.name===name)!;
  for(const slot of ix.accounts){
   if(['base_vault','quote_vault','user_base_token_account','user_quote_token_account','treasury_base_token_account','treasury_quote_token_account','bin_directory'].includes(slot.name))assert.equal('writable' in slot&&slot.writable,true,`${name}:${slot.name}`);
  }
 }
});

test('a claim over bins carries their pages: derived when absent, kept when complete, refused when partial',()=>{
 const pages=claimPages(k,[-300,-1,0,255,256]);
 assert.deepEqual(pages.map(a=>a.pubkey.toBase58()),[-2,-1,0,1].map(i=>pageAddress(k,i).toBase58()));
 assert.ok(pages.every(a=>a.isWritable&&!a.isSigner));
 // Derived: appended after the fixed accounts, ascending.
 const derived=claimInstruction({accounts,ids:[-300,-1,0,255,256]});
 assert.deepEqual(derived.keys.slice(11).map(a=>a.pubkey.toBase58()),pages.map(a=>a.pubkey.toBase58()));
 // Supplied in full (after a token context): used exactly as given.
 const context={pubkey:new PublicKey(new Uint8Array(32).fill(7)),isSigner:false,isWritable:false};
 const given=claimInstruction({accounts,ids:[-300,-1,0,255,256],remainingAccounts:[context,...pages]});
 assert.equal(given.keys.length,11+1+4);assert.ok(given.keys[11].pubkey.equals(context.pubkey));
 // A partial page list cannot be completed safely.
 assert.throws(()=>claimInstruction({accounts,ids:[-300,-1,0,255,256],remainingAccounts:[context,pages[0],pages[2]]}),/incomplete/);
 // Retained credit only: no bin, no page.
 assert.equal(claimInstruction({accounts,ids:[]}).keys.length,11);
 assert.deepEqual(claimPages(k,[]),[]);
});
