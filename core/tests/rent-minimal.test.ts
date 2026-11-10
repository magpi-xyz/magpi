// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Rent-minimal storage. Rent numbers are hand-checked with the default Rent
 * schedule: rent(bytes) = (128 + bytes) x 6,960 lamports; page bytes 373 + 138c,
 * position bytes 216 + 92r. Every snapshot is synthetic (no native artifact),
 * previews run the release WASM. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {buildMagpiInstruction,decodeInstruction,pageAddress,positionAddress,previewMove,priceQ64,type MarketAccount,type MovePreviewRequest} from '../src/market.js';
import {decodePosition} from '../src/state.js';
import {inspectPageAllocation} from '../src/page-allocation.js';
import {preparePlacementStorage} from '../src/bin-placement.js';
import {initializePosition} from '../src/lp-lifecycle.js';
import {planAtomicLiquidityPageCapacity} from '../src/page-capacity.js';
import {planOwnerExit,estimateExitComputeUnits} from '../src/exit.js';
import {packInstructionGroups} from '../src/atomic-transaction.js';
import {initializeBinPage,pageCreationStages,emptyBinPage,grownBinPage,resizedPosition,planExactPageStorage,planExactPositionRows,planExactPositionStorage,MAX_INITIAL_PAGE_SLOTS,MAX_INITIAL_POSITION_ROWS,MAX_POSITION_GROWTH_ROWS} from '../src/exact-storage.js';
import {planOpenPosition,planDeposit,planMove,planRecentre,planPartialWithdraw,planCompound,planSettleFees,planLaunch} from '../src/rent-minimal.js';
import * as api from '../src/index.js';
import {syntheticMarket,vault,BASE,QUOTE,creditPosition,withFundedPages,rentForBytes,POLICY} from './support/synthetic-market.js';
import type {RentAccount} from '../src/rent.js';

const STEP=10,ACTIVE=-2414,TOKEN=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const owner=new PublicKey(Buffer.alloc(32,9)),positionId=1n;
const rent=(bytes:number)=>BigInt(128+bytes)*6960n;
const ids=(lo:number,hi:number)=>Array.from({length:hi-lo+1},(_,i)=>lo+i);
const weights=(list:number[])=>list.map(id=>({id,weight:100}));
const names=(ixs:TransactionInstruction[])=>ixs.map(ix=>decodeInstruction(ix.data).name);
const args=(ix:TransactionInstruction)=>decodeInstruction(ix.data).args as Record<string,unknown>;
const market0=syntheticMarket({step:STEP,active:ACTIVE,principalBase:1_000_000n,principalQuote:1_000_000n});
const preview=(market:MarketAccount)=>({baseVault:vault(market0.key,BASE,1_000_000n),quoteVault:vault(market0.key,QUOTE,1_000_000n),anchor:[],timestamp:1_700_000_000n});
const asset=(mint:PublicKey,v:MarketAccount)=>({mint,vault:v.key,recipient:new PublicKey(Buffer.alloc(32,mint.equals(BASE)?41:42)),program:TOKEN});
const BIG=10_000_000_000n;

/** A page with explicit bins in slots 1..n (fresh-allocation order), the rest free. */
function pageWith(market:MarketAccount,pageIndex:number,capacity:number,bins:{id:number;shares?:bigint}[]):RentAccount{
 const page=emptyBinPage({market:market.key,pageIndex,binStepBps:STEP,capacity,lamports:rent(373+138*capacity)}),d=page.data;
 bins.forEach((b,i)=>{
  const slot=i+1,at=373+138*(slot-1),offset=b.id-pageIndex*256,price=priceQ64(b.id,STEP);
  d.fill(0,at,at+138);d.writeBigUInt64LE(price&((1n<<64n)-1n),at);d.writeBigUInt64LE(price>>64n,at+8);
  if(b.shares){d.writeBigUInt64LE(b.shares,at+16);d.writeBigUInt64LE(b.shares,at+32);}
  d[at+136]=offset;d[at+137]=1;d[53+offset]=slot;
 });
 d.writeUInt16LE(bins.length,46);d.writeUInt16LE(bins.length<capacity?bins.length+1:0,48);
 return page;
}
/** Position with explicit rows (synthetic; planner-only). */
function positionWith(market:PublicKey,capacity:number,rows:{id:number;shares:bigint}[]):RentAccount{
 const p=creditPosition({market,owner,positionId,capacity});
 rows.forEach((r,i)=>{p.data.writeInt32LE(r.id,216+92*i);p.data.writeBigUInt64LE(r.shares,220+92*i);});
 p.data.writeUInt16LE(rows.length,80);return p;
}
/** P1 state after the 25-bin open: produced by the WASM preview of a principal
 * credit move into an exactly created page (native-consistent bytes). */
function p1State(){
 const pos=creditPosition({market:market0.key,owner,positionId,capacity:25,creditBase:1_000_000n,creditQuote:1_000_000n});
 const r=previewMove({...preview(market0),market:market0,pages:[emptyBinPage({market:market0.key,pageIndex:-10,binStepBps:STEP,capacity:25})]},owner,pos,
  {positionId,expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,sources:[],principalCreditBase:1_000_000n,principalCreditQuote:1_000_000n,targets:weights(ids(-2426,-2402)),compoundFees:false,minBaseRedeployed:0n,minQuoteRedeployed:0n});
 const page={...emptyBinPage({market:market0.key,pageIndex:-10,binStepBps:STEP,capacity:25}),data:r.pagesAfter[0].data,lamports:rent(373+138*25)};
 return {market:withFundedPages(market0,25,[-10]),page,position:{...pos,data:r.positionAfter}};
}
const moveAll=(from:number[],to:number[]):MovePreviewRequest=>({positionId,expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,sources:from.map(id=>({id,fractionPpm:1_000_000})),targets:weights(to),compoundFees:false,minBaseRedeployed:0n,minQuoteRedeployed:0n});

test('page builder needs an explicit capacity; staged creation; empty page matches native layout',()=>{
 const payer=owner;
 assert.throws(()=>initializeBinPage({payer,market:market0.key,pageIndex:-10} as never),/explicit capacity/);
 for(const capacity of [-1,72,1.5])assert.throws(()=>initializeBinPage({payer,market:market0.key,pageIndex:-10,capacity}),/explicit capacity/);
 const ix=initializeBinPage({payer,market:market0.key,pageIndex:-10,capacity:25});
 assert.equal(names([ix])[0],'initialize_bin_page');assert.equal(Number(args(ix).page_index),-10);assert.equal(args(ix).bin_capacity,25n);
 assert.equal(MAX_INITIAL_PAGE_SLOTS,71);assert.equal(MAX_INITIAL_POSITION_ROWS,108);assert.equal(MAX_POSITION_GROWTH_ROWS,111);
 assert.deepEqual(pageCreationStages(25),[25]);assert.deepEqual(pageCreationStages(71),[71]);assert.deepEqual(pageCreationStages(72),[71,1]);assert.deepEqual(pageCreationStages(200),[71,74,55]);
 const empty=emptyBinPage({market:market0.key,pageIndex:-10,binStepBps:STEP,capacity:25});
 assert.equal(empty.data.length,373+138*25);assert.ok(empty.key.equals(pageAddress(market0.key,-10)));
 assert.deepEqual(inspectPageAllocation(empty,market0.key,-10,STEP),{capacity:25,allocated:0,ids:[]});
 // Native grow: new slots ascend ahead of the old free list.
 const used=pageWith(market0,-10,3,[{id:-2426}]),grown=grownBinPage(used,2);
 assert.equal(grown.data.readUInt16LE(48),4);assert.equal(grown.data.readUInt16LE(373+138*3),5);assert.equal(grown.data.readUInt16LE(373+138*4),2);
 assert.deepEqual(inspectPageAllocation(grown,market0.key,-10,STEP),{capacity:5,allocated:1,ids:[-2426]});
 // Initial position capacity follows the 10,240-byte CPI creation limit.
 assert.doesNotThrow(()=>initializePosition({owner,market:market0.key,positionId,capacity:108}));
 assert.throws(()=>initializePosition({owner,market:market0.key,positionId,capacity:109}),/1\.\.108/);
 assert.deepEqual(Object.keys(api).filter(k=>/Absolute|^absolute|Pilot|^pilot/.test(k)),[]);
 assert.equal(typeof api.planMove,'function');assert.equal(typeof api.packInstructionGroups,'function');assert.equal(typeof api.emptyBinPage,'function');
});

test('P1 open: one page of exactly 25 slots and a 25-row position, previewed into the new page',()=>{
 const base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 const plan=planOpenPosition({owner,market:market0,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,
  maximumBase:500_000n,maximumQuote:500_000n,pages:[{pageIndex:-10,account:null}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(market0)});
 assert.deepEqual(names(plan.instructions),['initialize_bin_page','initialize_position','add_liquidity']);
 assert.equal(args(plan.instructions[0]).bin_capacity,25n);assert.equal(args(plan.instructions[1]).bin_capacity,25n);
 assert.equal(plan.pages.pagesCreated,1);assert.equal(plan.pages.pages[0].bytesAfter,3823);
 assert.equal(plan.pages.totalRentLamports,27_498_960n);assert.equal(rent(3823),27_498_960n);
 assert.equal(plan.position.capacityAfter,25);assert.equal(plan.position.topUpLamports,18_402_240n);assert.equal(rent(2516),18_402_240n);
 assert.equal(plan.rent.totalPaidLamports,45_901_200n);assert.equal(plan.rent.pageRentRefundable,false);assert.equal(plan.pages.requirement,'exact');
 assert.equal(plan.preview!.rows.filter(r=>r.shares>0n).length,25);assert.deepEqual(plan.previewUnplacedTargets,[]);
 // Rent budget is enforced on page plus position rent.
 assert.throws(()=>planOpenPosition({owner,market:market0,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,maximumBase:500_000n,maximumQuote:500_000n,pages:[{pageIndex:-10,account:null}],rentForBytes,maximumRentLamports:45_901_199n,snapshot:preview(market0)}),/budget/);
 // Launch minimum: planLaunch = pool + page + position + deposit, packed into ONE transaction.
 const launch=planLaunch({owner,positionId,baseMint:BASE,quoteMint:QUOTE,baseTokenProgram:TOKEN,quoteTokenProgram:TOKEN,binStepBps:STEP,minFeeRatePpb:0,feePolicy:POLICY,initialActiveBinId:ACTIVE,
  base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),maxActiveBinSlippage:0,maximumBase:500_000n,maximumQuote:500_000n,rentForBytes,maximumRentLamports:BIG});
 assert.ok(launch.market.equals(market0.key));assert.deepEqual(names(launch.instructions),['initialize_pool','initialize_bin_page','initialize_position','add_liquidity']);
 assert.equal(launch.open.rent.totalPaidLamports,45_901_200n);
 const packed=packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:launch.groups});
 assert.equal(packed.transactionCount,1);assert.ok(packed.transactions[0].wireBytes<=1232);
 // A base-only launch cannot fund bins below the initial active bin: refused, not paid for.
 assert.throws(()=>planLaunch({owner,positionId,baseMint:BASE,quoteMint:QUOTE,baseTokenProgram:TOKEN,quoteTokenProgram:TOKEN,binStepBps:STEP,minFeeRatePpb:0,feePolicy:POLICY,initialActiveBinId:ACTIVE,
  base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),maxActiveBinSlippage:0,maximumBase:500_000n,maximumQuote:0n,rentForBytes,maximumRentLamports:BIG}),/receive nothing/);
});

test('base-only P1 open sizes pages and rows from the preview: 13 slots and 13 rows, not 25',()=>{
 const base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 const common={owner,market:market0,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,
  maximumBase:500_000n,maximumQuote:0n,pages:[{pageIndex:-10,account:null}],rentForBytes,maximumRentLamports:BIG};
 const plan=planOpenPosition({...common,snapshot:preview(market0)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.equal(plan.rows.requiredRows,13);assert.equal(plan.previewRows,13);assert.equal(plan.position.capacityAfter,13);
 assert.equal(args(plan.instructions[0]).bin_capacity,13n);assert.equal(args(plan.instructions[1]).bin_capacity,13n);
 assert.equal(plan.pages.totalRentLamports,rent(373+138*13));assert.equal(plan.position.topUpLamports,rent(216+92*13));
 assert.deepEqual(plan.previewUnplacedTargets,ids(-2426,-2415));assert.equal(plan.preview!.rows.filter(r=>r.shares>0n).length,13);
 // Without a preview the planner refuses rather than paying for empty targets.
 assert.throws(()=>planOpenPosition(common),/preview snapshot/);
 const blind=planOpenPosition({...common,allowUnplacedTargets:true});assert.equal(args(blind.instructions[0]).bin_capacity,25n);assert.equal(blind.sizing,'deterministic');
});

test('P1 widen 25 -> 73: page grows by exactly 48 slots and the position by exactly 48 rows, one transaction',()=>{
 const s=p1State();
 const plan=planMove({owner,market:s.market,position:s.position,request:moveAll(ids(-2426,-2402),ids(-2450,-2378)),pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions),['grow_bin_page_capacity','resize_position_capacity','move_liquidity']);
 assert.equal(args(plan.instructions[0]).additional_slots,48n);assert.equal(args(plan.instructions[1]).capacity_delta,48n);
 assert.equal(plan.pages!.pages[0].resultingCapacity,73);assert.equal(plan.pages!.totalRentLamports,46_103_040n);assert.equal(rent(10447)-rent(3823),46_103_040n);
 assert.equal(plan.position.topUpLamports,30_735_360n);assert.equal(rent(6932)-rent(2516),30_735_360n);
 assert.equal(plan.previewRows,73);assert.equal(plan.preview!.baseParked+plan.preview!.quoteParked,0n);
 // Deterministic sizing (no snapshot) reaches the same exact numbers.
 const bare=planMove({owner,market:s.market,position:s.position,request:moveAll(ids(-2426,-2402),ids(-2450,-2378)),pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,allowUnplacedTargets:true});
 assert.equal(bare.sizing,'deterministic');assert.deepEqual(bare.instructions.map(ix=>ix.data),plan.instructions.map(ix=>ix.data));
 const packed=packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:[plan.instructions]});
 assert.equal(packed.transactionCount,1);
 // Without the growth the move cannot land: the page has no free slot.
 assert.throws(()=>previewMove({...preview(s.market),market:s.market,pages:[s.page]},owner,s.position,moveAll(ids(-2426,-2402),ids(-2450,-2378))),/PageFull/);
});

function widened(){
 const s=p1State(),req=moveAll(ids(-2426,-2402),ids(-2450,-2378));
 const r=previewMove({...preview(s.market),market:s.market,pages:[grownBinPage(s.page,48)]},owner,resizedPosition(s.position,73),req);
 return {market:withFundedPages(market0,73,[-10]),page:{...grownBinPage(s.page,48,rent(373+138*73)),data:r.pagesAfter[0].data},position:{...resizedPosition(s.position,73),data:r.positionAfter,lamports:rent(216+92*73)}};
}
test('P1 narrow 73 -> 25: move then shrink by exactly 48 rows in one transaction; page keeps its slots, no page refund',()=>{
 const s=widened();
 const plan=planMove({owner,market:s.market,position:s.position,request:moveAll(ids(-2450,-2378),ids(-2426,-2402)),pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions),['move_liquidity','resize_position_capacity']);
 assert.equal(args(plan.instructions[1]).capacity_delta,-48n);
 assert.equal(plan.position.refundLamports,30_735_360n);assert.equal(plan.rent.positionRefundLamports,30_735_360n);
 assert.equal(plan.pages!.pages[0].action,'none');assert.equal(plan.pages!.totalRentLamports,0n);assert.equal(plan.rent.pageRentRefundable,false);
 const after=plan.preview!.pagesAfter[0].data;assert.equal(after.readUInt16LE(44),73);assert.equal(after.readUInt16LE(46),25);
 assert.equal(plan.previewRows,25);
 assert.equal(packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:[plan.instructions]}).transactionCount,1);
});

test('move frees before it places: a 25-bin re-centre into free page space needs zero page and zero row growth',()=>{
 const s=p1State(),req=moveAll(ids(-2426,-2402),ids(-2401,-2377));
 const plan=planMove({owner,market:s.market,position:s.position,request:req,pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions),['move_liquidity']);
 assert.equal(plan.pages!.totalNewSlots,0);assert.equal(plan.position.capacityAfter,25);assert.equal(plan.releasedPageSlots.length,25);assert.equal(plan.previewRows,25);
 // The conservative helper would have asked for 50 rows (and 25 page slots).
 assert.equal(preparePlacementStorage({expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,binStepBps:STEP,targetBinIds:ids(-2401,-2377),pageStates:[{pageIndex:-10,capacity:25,binIds:ids(-2426,-2402)}],positionCapacity:25,positionBinIds:ids(-2426,-2402)}).position.requiredCapacity,50);
 // Full-page variant from the audit: 73-slot full page re-centred onto 25 new bins needs no page growth.
 const w=widened(),full=planMove({owner,market:w.market,position:w.position,request:moveAll(ids(-2450,-2378),ids(-2377,-2353)),pages:[{pageIndex:-10,account:w.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(w.market)});
 assert.equal(full.pages!.totalNewSlots,0);assert.deepEqual(names(full.instructions),['move_liquidity','resize_position_capacity']);assert.equal(full.position.refundLamports,30_735_360n);
});

test('move into a page that does not exist yet is created and previewed in the same group',()=>{
 const s=p1State(),req=moveAll(ids(-2426,-2402),ids(-2304,-2280));
 const plan=planMove({owner,market:s.market,position:s.position,request:req,pages:[{pageIndex:-10,account:s.page},{pageIndex:-9,account:null}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions),['initialize_bin_page','move_liquidity']);
 // Above the active bin every target is base-only; each placed bin needs exactly one slot.
 const placed=plan.preview!.pagesAfter.find(p=>p.id===-9)!.data.readUInt16LE(46);
 assert.equal(args(plan.instructions[0]).bin_capacity,BigInt(placed));assert.equal(plan.pages!.pages[0].resultingCapacity,placed);
});

test('pages crossing a boundary, recycled free slots, present bins and the Follow worst case',()=>{
 const payer=owner,plan=(targetBinIds:number[],pages:{pageIndex:number;account:RentAccount|null}[],extra={})=>planExactPageStorage({payer,market:market0,targetBinIds,pages,rentForBytes,maximumTotalLamports:BIG,...extra});
 // -2565..-2546 spans page -11 (5 bins) and page -10 (15 bins): exactly 2 pages.
 const cross=plan(ids(-2565,-2546),[{pageIndex:-11,account:null},{pageIndex:-10,account:null}]);
 assert.equal(cross.pagesCreated,2);assert.deepEqual(cross.pages.map(p=>[p.pageIndex,p.additionalSlots,p.bytesAfter,p.rentLamports]),[[-11,5,1063,8_289_360n],[-10,15,2443,17_894_160n]]);
 assert.deepEqual(names(cross.instructions),['initialize_bin_page','initialize_bin_page']);
 // Page with 5 recycled free slots: 3 new bins need no growth; 6 need exactly one slot.
 const recycled=pageWith(market0,-10,30,ids(-2426,-2402).map(id=>({id})));
 assert.equal(plan([...ids(-2429,-2427),...ids(-2426,-2402)],[{pageIndex:-10,account:recycled}]).pages[0].additionalSlots,0);
 assert.equal(plan([...ids(-2432,-2427),...ids(-2426,-2402)],[{pageIndex:-10,account:recycled}]).pages[0].additionalSlots,1);
 // A bin already present needs no slot, even on a full page.
 const full=pageWith(market0,-10,25,ids(-2426,-2402).map(id=>({id})));
 const none=plan(ids(-2426,-2402),[{pageIndex:-10,account:full}]);assert.equal(none.pages[0].action,'none');assert.deepEqual(none.instructions,[]);
 // Missing snapshots and snapshots outside the envelope are refused.
 assert.throws(()=>plan(ids(-2426,-2402),[]),/Missing snapshot/);assert.throws(()=>plan(ids(-2426,-2402),[{pageIndex:-10,account:null},{pageIndex:-9,account:null}]),/Unexpected/);
 // FollowActiveBin: each page is sized for its own worst shift in [-1, +1].
 const follow=plan([-2306,-2305],[{pageIndex:-10,account:null},{pageIndex:-9,account:null}],{binPlacement:'FollowActiveBin',maxActiveBinSlippage:1});
 assert.equal(follow.requirement,'driftWorstCase');assert.deepEqual(follow.pages.map(p=>[p.pageIndex,p.additionalSlots,p.worstCaseShift]),[[-10,2,-1],[-9,1,1]]);
 assert.equal(planExactPositionRows({heldBinIds:[],targetBinIds:[-2306,-2305],binPlacement:'FollowActiveBin',maxActiveBinSlippage:1}).requirement,'driftWorstCase');
});

test('contention: a stale snapshot is re-planned to the new exact need, never padded',()=>{
 // Snapshot A: 5 free slots, 3 new bins -> zero growth. Another LP then takes 4
 // slots (snapshot B, 1 free). The A plan carries no slack; on chain it would
 // fail atomically with PageFull. The remedy is a fresh read: B needs exactly 2.
 const a=pageWith(market0,-10,30,ids(-2426,-2402).map(id=>({id})));
 const b=pageWith(market0,-10,30,[...ids(-2426,-2402),...ids(-2380,-2377)].map(id=>({id})));
 const targets=[...ids(-2429,-2427),...ids(-2426,-2402)];
 const fromA=planExactPageStorage({payer:owner,market:market0,targetBinIds:targets,pages:[{pageIndex:-10,account:a}],rentForBytes,maximumTotalLamports:BIG});
 const fromB=planExactPageStorage({payer:owner,market:market0,targetBinIds:targets,pages:[{pageIndex:-10,account:b}],rentForBytes,maximumTotalLamports:BIG});
 assert.equal(fromA.pages[0].additionalSlots,0);assert.equal(fromA.reservation,false);assert.equal(fromA.requiresSimulation,true);
 assert.equal(fromB.pages[0].additionalSlots,2);assert.equal(fromB.totalRentLamports,2n*138n*6960n);
});

test('position planner: exact create past 108 rows, exact growth, exact shrink refund',()=>{
 const big=planExactPositionStorage({owner,market:market0.key,positionId,existing:null,requiredRows:250,rentForBytes});
 assert.deepEqual(names(big.before),['initialize_position','resize_position_capacity','resize_position_capacity']);
 assert.deepEqual([args(big.before[0]).bin_capacity,args(big.before[1]).capacity_delta,args(big.before[2]).capacity_delta],[108n,111n,31n]);
 assert.equal(big.topUpLamports,rent(216+92*250));assert.equal(rent(23216),162_474_240n);
 const pos=positionWith(market0.key,73,ids(1,25).map(id=>({id,shares:10n})));
 const shrink=planExactPositionStorage({owner,market:market0.key,positionId,existing:pos,requiredRows:25,rentForBytes});
 assert.equal(shrink.action,'shrink');assert.equal(shrink.refundLamports,30_735_360n);assert.equal(args(shrink.after[0]).capacity_delta,-48n);
 assert.equal(planExactPositionStorage({owner,market:market0.key,positionId,existing:pos,requiredRows:73,rentForBytes}).action,'none');
 // Move peak: burns precede targets, so fully exited rows do not count.
 assert.equal(planExactPositionRows({heldBinIds:ids(1,73),exitingBinIds:ids(1,73),targetBinIds:ids(100,124)}).requiredRows,25);
 assert.equal(planExactPositionRows({heldBinIds:ids(1,10),exitingBinIds:ids(1,5),targetBinIds:ids(8,12)}).requiredRows,7);
 assert.throws(()=>planExactPositionRows({heldBinIds:[1],exitingBinIds:[2],targetBinIds:[]}),/not held/);
});

test('launch derives the new pool vaults itself and refuses foreign ones',()=>{
 const user=(mint:PublicKey)=>({mint,recipient:new PublicKey(Buffer.alloc(32,mint.equals(BASE)?41:42)),program:TOKEN});
 const common={owner,positionId,baseMint:BASE,quoteMint:QUOTE,baseTokenProgram:TOKEN,quoteTokenProgram:TOKEN,binStepBps:STEP,minFeeRatePpb:0,feePolicy:POLICY,initialActiveBinId:ACTIVE,
  targets:weights(ids(ACTIVE-2,ACTIVE+2)),maxActiveBinSlippage:0,maximumBase:1_000n,maximumQuote:1_000n,rentForBytes,maximumRentLamports:BIG};
 const plan=planLaunch({...common,base:user(BASE),quote:user(QUOTE)});
 assert.ok(plan.market.equals(market0.key));
 assert.ok(plan.baseVault.equals(vault(market0.key,BASE,0n).key)&&plan.quoteVault.equals(vault(market0.key,QUOTE,0n).key));
 const deposit=plan.instructions.at(-1)!;assert.equal(names([deposit])[0],'add_liquidity');
 // add_liquidity accounts 3 and 4 are the pool vaults: the derived ones, not caller input.
 assert.ok(deposit.keys[3].pubkey.equals(plan.baseVault)&&deposit.keys[4].pubkey.equals(plan.quoteVault));
 assert.throws(()=>planLaunch({...common,base:{...user(BASE),vault:new PublicKey(Buffer.alloc(32,77))},quote:user(QUOTE)}),/derived from the new market/);
 assert.throws(()=>planLaunch({...common,base:user(QUOTE),quote:user(BASE)}),/canonical order/);
 assert.equal(packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:plan.groups}).transactionCount,1);
});

test('synchronized re-centre: one move_liquidity moves the active bin and re-lays the whole position, zero rent',()=>{
 const s=p1State(),TARGET=-2440;
 const plan=planRecentre({owner,market:s.market,position:s.position,positionId,expectedActiveBinId:ACTIVE,syncActiveBinId:TARGET,targetBinIds:ids(TARGET-12,TARGET+12),shape:0,
  pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions),['move_liquidity']);
 assert.deepEqual(plan.request.sync,{targetActiveBinId:TARGET});
 assert.equal(plan.request.expectedActiveBinId,ACTIVE);assert.equal(plan.request.maxActiveBinSlippage,0);
 assert.deepEqual(plan.request.sources.map(x=>x.id),ids(-2426,-2402));assert.ok(plan.request.sources.every(x=>x.fractionPpm===1_000_000));
 assert.equal(plan.preview!.activeAfter,TARGET);
 assert.equal(plan.rent.totalPaidLamports,0n);assert.equal(plan.position.capacityAfter,plan.previewRows);
 // Conservation: everything withdrawn is moved or parked; nothing leaves the position.
 const v=plan.preview!;
 assert.equal(v.baseWithdrawn,v.baseMoved+v.baseParked);assert.equal(v.quoteWithdrawn,v.quoteMoved+v.quoteParked);
 // The instruction is token-free: owner, pool, position, event authority, program, then pages only.
 const move=plan.instructions[0];
 assert.ok(!move.keys.some(a=>a.pubkey.equals(vault(market0.key,BASE,0n).key)||a.pubkey.equals(vault(market0.key,QUOTE,0n).key)));
 // Sync takes the exact live active bin: a drift tolerance is refused.
 assert.throws(()=>planRecentre({owner,market:s.market,position:s.position,positionId,expectedActiveBinId:ACTIVE,syncActiveBinId:TARGET,maxActiveBinSlippage:1,targetBinIds:ids(TARGET-12,TARGET+12),shape:0,
  pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG}),/exact expected active bin/);
 // Without sync it is an ordinary re-range around the unchanged active bin.
 const plain=planRecentre({owner,market:s.market,position:s.position,positionId,expectedActiveBinId:ACTIVE,targetBinIds:ids(-2420,-2408),shape:0,
  pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plain.request.sync,undefined);assert.equal(plain.preview!.activeAfter,ACTIVE);
 assert.deepEqual(names(plain.instructions),['move_liquidity','resize_position_capacity']);
 assert.equal(args(plain.instructions[1]).capacity_delta,BigInt(plain.previewRows!-25));
});

test('synchronized re-centre onto a page that does not exist creates exactly the slots it fills, in the same group',()=>{
 const s=p1State(),TARGET=-2292;
 const plan=planRecentre({owner,market:s.market,position:s.position,positionId,expectedActiveBinId:ACTIVE,syncActiveBinId:TARGET,targetBinIds:ids(TARGET-12,TARGET+12),shape:0,
  pages:[{pageIndex:-10,account:s.page},{pageIndex:-9,account:null}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.equal(plan.sizing,'preview',plan.sizingNote??'');
 assert.deepEqual(names(plan.instructions).slice(0,1),['initialize_bin_page']);
 assert.equal(names(plan.instructions).filter(n=>n==='move_liquidity').length,1);
 const placed=plan.preview!.pagesAfter.find(x=>x.id===-9)!.data.readUInt16LE(46);
 assert.equal(args(plan.instructions[0]).bin_capacity,BigInt(placed));
 assert.equal(plan.preview!.activeAfter,TARGET);
 assert.equal(plan.pages!.pages.find(x=>x.pageIndex===-9)!.rentLamports,rent(373+138*placed));
 // The source page is not a target: it must not be passed to the page-growth plan, and gets no growth.
 assert.ok(!plan.pages!.pages.some(x=>x.pageIndex===-10));
 assert.equal(packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:[plan.instructions]}).transactionCount,1);
});

test('fee settlement is one group: compound_fees first, then claim_swap_fee with its pages; zero rent into held bins',()=>{
 const s=p1State(),base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 const common={owner,market:s.market,positionId,position:s.position,base:asset(BASE,base),quote:asset(QUOTE,quote),rentForBytes,maximumRentLamports:BIG};
 const both=planSettleFees({...common,pages:[{pageIndex:-10,account:s.page}],
  compound:{sourceBinIds:ids(-2426,-2420),targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0},claim:{ids:'held'}});
 assert.deepEqual(names(both.instructions),['compound_fees','claim_swap_fee']);assert.deepEqual(both.order,['compound_fees','claim_swap_fee']);
 assert.equal(both.rent.totalPaidLamports,0n);assert.deepEqual(both.claimIds,ids(-2426,-2402));
 // The claim carries the page of its bins, writable, after the 11 fixed accounts.
 const claim=both.instructions[1];
 assert.equal(claim.keys.length,12);assert.ok(claim.keys[11].pubkey.equals(pageAddress(market0.key,-10)));assert.equal(claim.keys[11].isWritable,true);
 assert.equal(packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:400_000,microLamports:0n,groups:[both.instructions]}).transactionCount,1);
 // Claim only: no page snapshot needed. Compound only: no claim.
 assert.deepEqual(names(planSettleFees({...common,claim:{ids:ids(-2410,-2402),side:'base'}}).instructions),['claim_swap_fee']);
 assert.deepEqual(names(planSettleFees({...common,pages:[{pageIndex:-10,account:s.page}],compound:{sourceBinIds:[],targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0}}).instructions),['compound_fees']);
 // Fail closed: bins the position does not hold, and an empty request.
 assert.throws(()=>planSettleFees({...common,claim:{ids:[-2500]}}),/not held/);
 assert.throws(()=>planSettleFees({...common,pages:[{pageIndex:-10,account:s.page}],compound:{sourceBinIds:[-2500],targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0}}),/not held/);
 assert.throws(()=>planSettleFees(common),/Nothing to settle/);
});

test('partial withdrawal refunds exactly the deleted rows; deposit and compound grow only for new bins',()=>{
 const s=p1State(),rows=decodePosition(s.position).rows;
 const base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 const w=planPartialWithdraw({owner,market:market0.key,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),pages:[s.page.key],
  rows:[...rows.slice(0,10).map(r=>({id:r.id,shares:r.shares})),{id:rows[10].id,shares:1n}],minimumNetBase:0n,minimumNetQuote:0n,position:s.position,rentForBytes});
 assert.deepEqual(names(w.instructions),['remove_liquidity','resize_position_capacity']);assert.equal(args(w.instructions[1]).capacity_delta,-10n);
 assert.equal(w.position.refundLamports,10n*92n*6960n);assert.equal(w.position.refundLamports,6_403_200n);
 assert.throws(()=>planPartialWithdraw({owner,market:market0.key,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),pages:[s.page.key],rows:[{id:rows[0].id,shares:rows[0].shares+1n}],minimumNetBase:0n,minimumNetQuote:0n,position:s.position,rentForBytes}),/exceeds/);
 const d=planDeposit({owner,market:s.market,positionId,position:s.position,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2430,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,
  maximumBase:500_000n,maximumQuote:500_000n,pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)});
 assert.deepEqual(names(d.instructions),['grow_bin_page_capacity','resize_position_capacity','add_liquidity']);
 assert.equal(args(d.instructions[0]).additional_slots,4n);assert.equal(args(d.instructions[1]).capacity_delta,4n);assert.equal(d.sizing,'preview');assert.deepEqual(d.previewUnplacedTargets,[]);
 const c=planCompound({owner,pool:market0.key,market:s.market,positionId,position:s.position,sourceBinIds:[],targets:weights(ids(-2428,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,minBaseCompounded:0n,minQuoteCompounded:0n,
  pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,allowUnplacedTargets:true});
 assert.deepEqual(names(c.instructions),['grow_bin_page_capacity','resize_position_capacity','compound_fees']);assert.equal(args(c.instructions[0]).additional_slots,2n);assert.equal(c.sizing,'deterministic');
});

test('P1 exit is one transaction; compute stays 1.4M unless the estimate is requested',()=>{
 const s=p1State(),rows=decodePosition(s.position).rows.map(r=>({id:r.id,shares:r.shares}));
 const common={owner,market:market0.key,baseVault:vault(market0.key,BASE,0n).key,quoteVault:vault(market0.key,QUOTE,0n).key,userBase:new PublicKey(Buffer.alloc(32,41)),userQuote:new PublicKey(Buffer.alloc(32,42)),
  positionId,pages:[s.page.key],minimumBase:0n,minimumQuote:0n,baseTokenProgram:TOKEN,quoteTokenProgram:TOKEN};
 const exit=planOwnerExit({...common,rows});
 assert.equal(exit.transactions.length,1);assert.deepEqual(names(exit.transactions[0].slice(1)),['remove_liquidity','claim_swap_fee','close_position']);
 assert.deepEqual(exit.computeUnitLimits,[1_400_000]);
 const estimated=planOwnerExit({...common,rows,computeLimit:'estimate'});
 const units=estimateExitComputeUnits({removalSegments:[25],heldRows:25,pages:1,claim:true,close:true});
 assert.equal(units,Math.ceil((20_490+1_198*24+250*25+2_000+23_619+1_945)*1.3)+20_000);assert.deepEqual(estimated.computeUnitLimits,[units]);
 assert.equal(api.estimateExitComputeUnits,estimateExitComputeUnits);assert.equal(api.EXIT_COMPUTE_COSTS.claim,23_619);
 // Token-2022 always keeps 1.4M, even when the estimate is requested.
 const t22=new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
 assert.deepEqual(planOwnerExit({...common,rows,computeLimit:'estimate',baseTokenProgram:t22}).computeUnitLimits,[1_400_000]);
 const noClaim=planOwnerExit({...common,rows,includeClaim:false,computeLimit:90_000});
 assert.deepEqual(names(noClaim.transactions[0].slice(1)),['remove_liquidity','close_position']);assert.deepEqual(noClaim.computeUnitLimits,[90_000]);
 // Removal segments are capped at 64 rows (the measured maximum) unless raised explicitly.
 const wide=widened(),r73=decodePosition(wide.position).rows.map(r=>({id:r.id,shares:r.shares}));
 const segments=(plan:ReturnType<typeof planOwnerExit>)=>plan.operationInstructions.filter(ix=>decodeInstruction(ix.data).name==='remove_liquidity').map(ix=>api.decodeRemovalBins(Buffer.from(args(ix).removal_bins as Uint8Array)).length);
 assert.deepEqual(segments(planOwnerExit({...common,rows:r73,pages:[wide.page.key],minimumBase:0n,minimumQuote:0n})),[64,9]);
 assert.deepEqual(segments(planOwnerExit({...common,rows:r73,pages:[wide.page.key],maxSegmentRows:73})),[73]);
});

test('atomic page planner creates absent pages in the same transaction only when asked',()=>{
 const pk=positionAddress(market0.key,owner,positionId);
 const move=(targets:number[])=>buildMagpiInstruction('move_liquidity',{owner,pool:market0.key,position:pk},{args:{expected_active_bin_id:ACTIVE,max_active_bin_slippage:0,source_bins:[],principal_credit_base:1n,principal_credit_quote:0n,target_bins:api.encodeTargetBins(weights(targets)),compound_fees:false,min_base_redeployed:0n,min_quote_redeployed:0n}},
  [...new Set(targets.map(id=>Math.floor(id/256)))].map(id=>({pubkey:pageAddress(market0.key,id),isSigner:false,isWritable:true})));
 const p25=planAtomicLiquidityPageCapacity({payer:owner,instruction:move(ids(-2426,-2402)),market:market0,existing:[],initializeMissingPages:true,rentForBytes,maximumTotalLamports:BIG});
 assert.deepEqual(names(p25.preparation),['initialize_bin_page']);assert.equal(args(p25.preparation[0]).bin_capacity,25n);assert.equal(p25.estimatedTotalLamports,27_498_960n);assert.equal(p25.pages[0].created,true);
 const p100=planAtomicLiquidityPageCapacity({payer:owner,instruction:move(ids(-2500,-2401)),market:market0,existing:[],initializeMissingPages:true,rentForBytes,maximumTotalLamports:BIG});
 assert.deepEqual(names(p100.preparation),['initialize_bin_page','grow_bin_page_capacity']);assert.deepEqual([args(p100.preparation[0]).bin_capacity,args(p100.preparation[1]).additional_slots],[71n,29n]);
 assert.equal(p100.estimatedTotalLamports,rent(373+138*100));
 assert.throws(()=>planAtomicLiquidityPageCapacity({payer:owner,instruction:move(ids(-2426,-2402)),market:market0,existing:[],rentForBytes,maximumTotalLamports:BIG}),/has no snapshot/);
 // The resize and the compute-budget pair are counted in the same packet check.
 const resize=api.resizePositionCapacity(owner,pk,48,owner);
 const withResize=planAtomicLiquidityPageCapacity({payer:owner,instruction:move(ids(-2426,-2402)),market:market0,existing:[],initializeMissingPages:true,rentForBytes,maximumTotalLamports:BIG,extraInstructions:{beforeLiquidity:[resize]},reserveComputeBudget:true});
 assert.deepEqual(names(withResize.transaction.instructions),['initialize_bin_page','resize_position_capacity','move_liquidity']);assert.ok(withResize.signedTransactionBytes>p25.signedTransactionBytes);
});

test('packInstructionGroups packs whole groups greedily and never splits one',()=>{
 const memo=(n:number,bytes:number)=>new TransactionInstruction({programId:new PublicKey(Buffer.alloc(32,200+n)),keys:[],data:Buffer.alloc(bytes,n)});
 const groups=[[memo(1,300)],[memo(2,300),memo(3,100)],[memo(4,300)],[memo(5,300)]];
 const packed=packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:200_000,microLamports:0n,groups,computeUnitsPerGroup:[1,2,3,4]});
 assert.deepEqual(packed.transactions.map(t=>t.groups),[[0,1],[2,3]]);assert.ok(packed.transactions.every(t=>t.wireBytes<=1232));
 assert.deepEqual(packed.transactions.map(t=>t.computeUnitLimit),[3,7]);
 assert.equal(packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:200_000,microLamports:0n,groups:[[memo(1,100)],[memo(2,100)]]}).transactionCount,1);
 assert.throws(()=>packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:200_000,microLamports:0n,groups:[[memo(1,700),memo(2,700)]]}),/never split/);
});

test('planners refuse to pay for storage nothing lands in unless the caller opts in',()=>{
 const s=p1State(),base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 // Move without a preview: no way to know which targets receive value.
 assert.throws(()=>planMove({owner,market:s.market,position:s.position,request:moveAll(ids(-2426,-2402),ids(-2450,-2378)),pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG}),/needs a preview snapshot/);
 // Compound into new bins has no preview either; into held bins it needs no storage and no opt-in.
 const compound={owner,pool:market0.key,market:s.market,positionId,position:s.position,sourceBinIds:[] as number[],expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,minBaseCompounded:0n,minQuoteCompounded:0n,pages:[{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG};
 assert.throws(()=>planCompound({...compound,targets:weights(ids(-2428,-2402))}),/allowUnplacedTargets/);
 const held=planCompound({...compound,targets:weights(ids(-2426,-2402))});
 assert.deepEqual(names(held.instructions),['compound_fees']);assert.equal(held.rent.totalPaidLamports,0n);
 // A page that does not exist and would receive no bin is never created silently:
 // with no quote budget the bins below the active bin (page -11) receive nothing.
 const deposit={owner,market:s.market,positionId,position:s.position,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights([...ids(-2562,-2561),...ids(-2410,-2402)]),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,
  maximumBase:500_000n,maximumQuote:0n,pages:[{pageIndex:-11,account:null},{pageIndex:-10,account:s.page}],rentForBytes,maximumRentLamports:BIG,snapshot:preview(s.market)};
 assert.throws(()=>planDeposit(deposit),/Page -11 would be created empty: targets -2562\.\.-2561/);
 const opted=planDeposit({...deposit,allowEmptyPages:true});
 assert.equal(names(opted.instructions)[0],'initialize_bin_page');assert.equal(args(opted.instructions[0]).bin_capacity,0n);assert.deepEqual(opted.previewUnplacedTargets.slice(0,2),[-2562,-2561]);
 // Dropping the targets that receive nothing needs neither the page nor the opt-in.
 const trimmed=planDeposit({...deposit,targets:weights(ids(-2410,-2402)),pages:[{pageIndex:-10,account:s.page}]});
 assert.ok(!names(trimmed.instructions).includes('initialize_bin_page'));
});

test('a lamports-only account at a page or position address is planned as absent and its lamports are credited',()=>{
 const base=vault(market0.key,BASE,1_000_000n),quote=vault(market0.key,QUOTE,1_000_000n);
 const dust=(key:PublicKey,lamports:bigint):RentAccount=>({key,owner:SystemProgram.programId,data:Buffer.alloc(0),lamports,executable:false});
 const common={owner,market:market0,positionId,base:asset(BASE,base),quote:asset(QUOTE,quote),targets:weights(ids(-2426,-2402)),expectedActiveBinId:ACTIVE,maxActiveBinSlippage:0,
  maximumBase:500_000n,maximumQuote:500_000n,rentForBytes,maximumRentLamports:BIG,snapshot:preview(market0)};
 const clean=planOpenPosition({...common,pages:[{pageIndex:-10,account:null}]});
 const funded=planOpenPosition({...common,pages:[{pageIndex:-10,account:dust(pageAddress(market0.key,-10),1_000n)}],existingPosition:dust(positionAddress(market0.key,owner,positionId),2_000n)});
 assert.deepEqual(names(funded.instructions),names(clean.instructions));assert.deepEqual(funded.instructions.map(ix=>ix.data),clean.instructions.map(ix=>ix.data));
 assert.equal(funded.rent.totalPaidLamports,clean.rent.totalPaidLamports-3_000n);assert.equal(funded.sizing,'preview');
});

test('packing splits on the compute budget and never clamps it; launch groups are ordered, not falsely atomic',()=>{
 const memo=(n:number)=>new TransactionInstruction({programId:SystemProgram.programId,keys:[],data:Buffer.from([n])});
 const pack=(units:number[])=>packInstructionGroups({payer:owner,recentBlockhash:PublicKey.default.toBase58(),computeUnitLimit:200_000,microLamports:0n,groups:units.map((_,i)=>[memo(i)]),computeUnitsPerGroup:units});
 const one=pack([600_000,700_000]);assert.equal(one.transactionCount,1);assert.equal(one.transactions[0].computeUnitLimit,1_300_000);
 const two=pack([800_000,700_000]);assert.equal(two.transactionCount,2);assert.deepEqual(two.transactions.map(t=>t.computeUnitLimit),[800_000,700_000]);
 assert.throws(()=>pack([1_400_001]),/never split/);
 const user=(mint:PublicKey)=>({mint,recipient:new PublicKey(Buffer.alloc(32,mint.equals(BASE)?41:42)),program:TOKEN});
 const common={owner,positionId,baseMint:BASE,quoteMint:QUOTE,baseTokenProgram:TOKEN,quoteTokenProgram:TOKEN,binStepBps:STEP,minFeeRatePpb:0,feePolicy:POLICY,initialActiveBinId:ACTIVE,base:user(BASE),quote:user(QUOTE),
  targets:weights(ids(ACTIVE-2,ACTIVE+2)),maxActiveBinSlippage:0,maximumBase:1_000n,maximumQuote:1_000n,rentForBytes,maximumRentLamports:BIG};
 const launch=planLaunch(common);assert.equal(launch.atomicRequired,false);assert.equal(launch.orderedGroups,true);assert.equal(launch.open.atomicRequired,true);
 assert.throws(()=>planLaunch({...common,binPlacement:'FollowActiveBin'}),/Absolute placement/);
});
