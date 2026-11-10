// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Rent-minimal storage: exactly the page slots and position rows an action needs.
 *
 * Owner rule: create only the pages needed, when needed, with only the slots
 * needed; grow by exactly the shortfall; shrink positions by exactly the spare
 * rows and report the refund. Every planner here is a snapshot calculation, not
 * a reservation: concurrent LPs can consume free slots or grow a page between
 * the read and execution. A plan that no longer fits fails atomically on chain
 * (PageFull/PositionFull); the remedy is to re-read and re-plan, never to pad.
 *
 * Shared pages have NO shrink or close instruction: page rent is never refunded
 * (`pageRentRefundable: false`). A slot freed when the last shareholder of a
 * bin exits is recycled only within that page. Position rent is refundable by
 * `resize_position_capacity` with a negative delta (exact Rent difference) and
 * by `close_position`.
 */
import {PublicKey,SystemProgram,type TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from './index.js';
import {buildMagpiInstruction,pageAddress,positionAddress,positionAccountSize,priceQ64,type MarketAccount} from './market.js';
import {decodeMarket} from './state.js';
import {inspectPageAllocation} from './page-allocation.js';
import {growBinPageCapacity} from './page-capacity.js';
import {positionAllocationCapacity,resizePositionCapacity,type RentAccount} from './rent.js';
import {placementMode,type BinPlacement} from './bin-placement.js';

export const PAGE_HEADER_BYTES=373,PAGE_SLOT_BYTES=138,POSITION_HEADER_BYTES=216,POSITION_ROW_BYTES=92;
export const MAX_PAGE_SLOTS=256,MAX_POSITION_ROWS=2048;
/** Solana's per-instruction account-data increase, for creation by CPI and for realloc alike. */
export const MAX_ACCOUNT_DATA_INCREASE=10240;
/** initialize_bin_page creates through Anchor `init` (a system CPI): floor((10240-373)/138). */
export const MAX_INITIAL_PAGE_SLOTS=Math.floor((MAX_ACCOUNT_DATA_INCREASE-PAGE_HEADER_BYTES)/PAGE_SLOT_BYTES);
/** grow_bin_page_capacity's native per-instruction bound. */
export const MAX_PAGE_GROWTH_SLOTS=74;
/** initialize_position creates through Anchor `init`: floor((10240-216)/92). */
export const MAX_INITIAL_POSITION_ROWS=Math.floor((MAX_ACCOUNT_DATA_INCREASE-POSITION_HEADER_BYTES)/POSITION_ROW_BYTES);
/** resize_position_capacity reallocs by at most 10,240 bytes: floor(10240/92). */
export const MAX_POSITION_GROWTH_ROWS=Math.floor(MAX_ACCOUNT_DATA_INCREASE/POSITION_ROW_BYTES);
export function pageAccountSize(slots:number):number{
 if(!Number.isInteger(slots)||slots<0||slots>MAX_PAGE_SLOTS)throw Error('Invalid page capacity');
 return PAGE_HEADER_BYTES+PAGE_SLOT_BYTES*slots;
}
const atom=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
const pageOf=(id:number)=>Math.floor(id/256);
const quote=(rentForBytes:(bytes:number)=>bigint,bytes:number)=>{const n=rentForBytes(bytes);if(!atom(n)||n===0n)throw Error('Invalid rent quote');return n;};
const pageIndexValid=(n:number)=>Number.isInteger(n)&&n>=-2048&&n<=2047;

/** Create one page with an explicit slot count. There is no default: the
 * caller states exactly how many bins the page must hold (0 is valid: a page
 * that must exist as an instruction account but receives no bin). Creation is limited
 * to MAX_INITIAL_PAGE_SLOTS (71); stage larger pages with growBinPageCapacity
 * in the same transaction (`pageCreationStages`). */
export function initializeBinPage(p:{payer:PublicKey;market:PublicKey;pageIndex:number;capacity:number}):TransactionInstruction{
 if(!pageIndexValid(p.pageIndex))throw Error('Invalid page index');
 if(typeof p.capacity!=='number'||!Number.isInteger(p.capacity)||p.capacity<0||p.capacity>MAX_INITIAL_PAGE_SLOTS)throw Error(`Page creation needs an explicit capacity of 0..${MAX_INITIAL_PAGE_SLOTS} slots; stage larger pages with growBinPageCapacity in the same transaction`);
 return buildMagpiInstruction('initialize_bin_page',{payer:p.payer,pool:p.market,bin_page:pageAddress(p.market,p.pageIndex),system_program:SystemProgram.programId},{page_index:p.pageIndex,bin_capacity:p.capacity});
}
/** Slot counts for creating a page of `slots`: the creation size, then <=74-slot growths. */
export function pageCreationStages(slots:number):number[]{
 if(!Number.isInteger(slots)||slots<0||slots>MAX_PAGE_SLOTS)throw Error('Invalid page creation size');
 const stages=[Math.min(MAX_INITIAL_PAGE_SLOTS,slots)];
 for(let left=slots-stages[0];left>0;left-=MAX_PAGE_GROWTH_SLOTS)stages.push(Math.min(MAX_PAGE_GROWTH_SLOTS,left));
 return stages;
}
/** <=111-row resize stages for growing a position by `rows`. */
function positionGrowthStages(rows:number):number[]{const out:number[]=[];for(let left=rows;left>0;left-=MAX_POSITION_GROWTH_ROWS)out.push(Math.min(MAX_POSITION_GROWTH_ROWS,left));return out;}

/** The page exactly as native `initialize_bin_page` leaves it: tag, pool, index,
 * step, capacity, no bins, every slot on the free list in ascending order.
 * `inspectPageAllocation` and the WASM previews accept it, so a deposit or move
 * into a page that does not exist yet can be previewed and created in one
 * transaction. Lamports default to zero; pass the rent minimum for realism. */
export function emptyBinPage(p:{market:PublicKey;pageIndex:number;binStepBps:number;capacity:number;lamports?:bigint}):RentAccount{
 // Bin step bound: MAX_STEP_BPS = 500.
 if(!pageIndexValid(p.pageIndex)||!Number.isInteger(p.binStepBps)||p.binStepBps<1||p.binStepBps>500)throw Error('Invalid page identity');
 pageAccountSize(p.capacity);
 const data=Buffer.alloc(PAGE_HEADER_BYTES),id=Buffer.alloc(2);id.writeInt16LE(p.pageIndex);
 const [key,bump]=PublicKey.findProgramAddressSync([Buffer.from('magpi-page-v1'),p.market.toBuffer(),id],PROGRAM_ID);
 data.write('MGPIPG01');p.market.toBuffer().copy(data,8);data.writeInt16LE(p.pageIndex,40);data.writeUInt16LE(p.binStepBps,42);data[50]=bump;
 // Native initialize is grow(data, 0, capacity) on the zeroed header.
 return grownBinPage({key,owner:PROGRAM_ID,data,lamports:p.lamports??0n,executable:false},p.capacity);
}
/** The page as native `grow_bin_page_capacity` leaves it:
 * new slots old+1..new are linked in ascending order ahead of the previous free
 * list. Lamports become `lamports` when given, else unchanged. */
export function grownBinPage(page:RentAccount,additionalSlots:number,lamports?:bigint):RentAccount{
 const old=page.data.readUInt16LE(44),next=old+additionalSlots;
 if(!Number.isInteger(additionalSlots)||additionalSlots<0||page.data.length!==pageAccountSize(old)||next>MAX_PAGE_SLOTS)throw Error('Invalid page growth');
 if(additionalSlots===0)return lamports===undefined?page:{...page,lamports};
 const data=Buffer.alloc(pageAccountSize(next));page.data.copy(data);
 const free=data.readUInt16LE(48);
 for(let slot=old+1;slot<=next;slot++)data.writeUInt16LE(slot===next?free:slot+1,PAGE_HEADER_BYTES+PAGE_SLOT_BYTES*(slot-1));
 data.writeUInt16LE(old+1,48);data.writeUInt16LE(next,44);
 return {...page,data,lamports:lamports??page.lamports};
}
/** The position as native resize leaves it: zero-extended (growth) or truncated
 * unused tail (shrink), capacity rewritten; rows and credits unchanged. */
export function resizedPosition<A extends MarketAccount>(account:A,capacity:number):A{
 const count=account.data.readUInt16LE(80);
 if(capacity<count)throw Error('Capacity below live rows');
 const data=Buffer.alloc(positionAccountSize(capacity));account.data.copy(data,0,0,Math.min(data.length,account.data.length));data.writeUInt16LE(capacity,82);
 return {...account,data};
}

export type PageSnapshot={pageIndex:number;account:RentAccount|null};
/** A market that may not exist yet (launch planning): its address and bin step. */
export type MarketIdentity={key:PublicKey;binStepBps:number};
/** Authenticated key and step from market bytes, or a validated identity. */
export function marketIdentity(m:MarketAccount|MarketIdentity):{key:PublicKey;step:number}{
 if('data' in m){const d=decodeMarket(m);return {key:d.key,step:d.step};}
 if(!(m.key instanceof PublicKey)||!Number.isInteger(m.binStepBps)||m.binStepBps<1||m.binStepBps>500)throw Error('Invalid market identity');
 return {key:m.key,step:m.binStepBps};
}
export type PageStage={kind:'initialize'|'grow';slots:number;capacityAfter:number;bytesAfter:number;rentTopUpLamports:bigint};
export type ExactPagePlan={
 pageIndex:number;key:PublicKey;action:'create'|'grow'|'none';
 /** null when the page does not exist. */
 existingCapacity:number|null;allocatedSlots:number;freeSlots:number;
 /** Bins requested on this page (at the worst-case shift under FollowActiveBin). */
 targetBinIds:number[];missingBinIds:number[];
 /** Slots this action frees before allocating (sole-holder full burns not retargeted). */
 releasedSlots:number;
 /** Exact new slots: missing bins minus free and released slots, never below zero;
  * or the count a preview measured (`basis: 'measured'`), in which case
  * `missingBinIds` and `releasedSlots` still describe the computed bound. */
 additionalSlots:number;basis:'computed'|'measured';resultingCapacity:number;worstCaseShift:number;
 stages:PageStage[];bytesBefore:number;bytesAfter:number;rentLamports:bigint;
 instructions:TransactionInstruction[];
 /** The page as it stands after this plan's instructions, for previews. */
 accountAfter:RentAccount;
};
function placementShifts(p:{binPlacement?:BinPlacement;maxActiveBinSlippage?:number;targetCount:number}):number[]{
 if(placementMode(p.binPlacement)==='Absolute')return [0];
 const s=p.maxActiveBinSlippage;
 if(s===undefined||!Number.isInteger(s)||s<0||s>0xffffffff)throw Error('FollowActiveBin storage planning requires maxActiveBinSlippage');
 if((2*s+1)*Math.max(1,p.targetCount)>4_000_000)throw Error('Drift window too large for an exact worst-case plan; use Absolute placement or a smaller slippage');
 return Array.from({length:2*s+1},(_,i)=>i-s);
}
function sortedIds(ids:readonly number[],what:string){
 if(ids.length>MAX_POSITION_ROWS||ids.some((n,i)=>!Number.isInteger(n)||Math.abs(n)>=524288||(i>0&&n<=ids[i-1])))throw Error(`Sorted unique ${what} bin IDs required`);
}

/** Exact page storage for target bins. `pages` must list every page the targets
 * can touch, with `account: null` for a page that does not exist (a system
 * account holding only lamports is also treated as absent). For each page:
 * - absent: create with exactly the number of new bins (creation <=71 slots,
 *   then <=74-slot growths, all in the caller's one transaction);
 * - present: grow by max(0, new bins - free slots - released slots);
 * - otherwise nothing.
 * Bins already on the page need no slot; recycled free slots are reused.
 * `releasedBinIds` are bins this same action empties first (a move's sole-holder
 * full burns, which native releases before allocating targets).
 * FollowActiveBin targets land at target+shift for any shift in the signed
 * window [-maxActiveBinSlippage, +maxActiveBinSlippage]: each page is sized for
 * its own worst shift, reported as `requirement: 'driftWorstCase'`.
 * Absolute targets need no drift allowance (`requirement: 'exact'`). */
export function planExactPageStorage(p:{payer:PublicKey;market:MarketAccount|MarketIdentity;targetBinIds:number[];pages:PageSnapshot[];rentForBytes:(bytes:number)=>bigint;maximumTotalLamports:bigint;binPlacement?:BinPlacement;maxActiveBinSlippage?:number;releasedBinIds?:number[];
 /** Exact new slots per page measured by a preview (planMove); replaces the computed shortfall for listed pages. */
 measuredAdditionalSlots?:ReadonlyMap<number,number>}){
 const m=marketIdentity(p.market);
 if(!atom(p.maximumTotalLamports))throw Error('Invalid rent budget');
 if(!p.targetBinIds.length)throw Error('Page planning needs at least one target bin');
 sortedIds(p.targetBinIds,'target');
 const shifts=placementShifts({...p,targetCount:p.targetBinIds.length});
 for(const d of [shifts[0],shifts.at(-1)!])for(const t of [p.targetBinIds[0],p.targetBinIds.at(-1)!])priceQ64(t+d,m.step);
 const released=[...new Set(p.releasedBinIds??[])];
 const envelope=new Set<number>();
 for(const t of p.targetBinIds)for(let page=pageOf(t+shifts[0]);page<=pageOf(t+shifts.at(-1)!);page++)envelope.add(page);
 if(envelope.size>255)throw Error('Target envelope exceeds the native 255-page context');
 const snapshots=new Map<number,RentAccount|null>();
 for(const s of p.pages){
  if(!pageIndexValid(s.pageIndex)||snapshots.has(s.pageIndex))throw Error('Duplicate or invalid page snapshot');
  if(!envelope.has(s.pageIndex))throw Error(`Unexpected page snapshot ${s.pageIndex}: outside the target envelope`);
  snapshots.set(s.pageIndex,s.account);
 }
 const plans:ExactPagePlan[]=[];let totalRentLamports=0n;
 for(const pageIndex of [...envelope].sort((a,b)=>a-b)){
  if(!snapshots.has(pageIndex))throw Error(`Missing snapshot for page ${pageIndex}; pass account null when the page does not exist`);
  const key=pageAddress(m.key,pageIndex),raw=snapshots.get(pageIndex)!;
  if(raw&&!raw.key.equals(key))throw Error('Page snapshot address mismatch');
  const absent=!raw||(raw.owner.equals(SystemProgram.programId)&&raw.data.length===0&&!raw.executable);
  const state=absent?{capacity:0,allocated:0,ids:[] as number[]}:inspectPageAllocation(raw!,m.key,pageIndex,m.step);
  const present=new Set(state.ids),free=state.capacity-state.allocated;
  const releasedHere=released.filter(id=>pageOf(id)===pageIndex);
  if(releasedHere.some(id=>!present.has(id)))throw Error('Released bin is not on its page snapshot');
  let worst=-1,worstShift=0,worstIds:number[]=[],worstMissing:number[]=[],worstReleased=0;
  for(const d of shifts){
   const ids=p.targetBinIds.map(t=>t+d).filter(id=>pageOf(id)===pageIndex);
   if(!ids.length)continue;
   const set=new Set(ids),missing=ids.filter(id=>!present.has(id));
   const freed=releasedHere.filter(id=>!set.has(id)).length;
   const shortfall=Math.max(0,missing.length-free-freed);
   if(shortfall>worst){worst=shortfall;worstShift=d;worstIds=ids;worstMissing=missing;worstReleased=freed;}
  }
  const measured=p.measuredAdditionalSlots?.get(pageIndex);
  if(measured!==undefined&&(!Number.isInteger(measured)||measured<0))throw Error('Invalid measured page growth');
  const additionalSlots=measured??Math.max(0,worst),resultingCapacity=state.capacity+additionalSlots;
  if(resultingCapacity>MAX_PAGE_SLOTS)throw Error(`Page ${pageIndex} would need ${resultingCapacity} slots; the page maximum is 256. Narrow the targets or re-plan`);
  const stages:PageStage[]=[],instructions:TransactionInstruction[]=[];
  let lamports=raw?.lamports??0n,capacity=state.capacity;
  const counts=absent?pageCreationStages(additionalSlots):Array.from({length:Math.ceil(additionalSlots/MAX_PAGE_GROWTH_SLOTS)},(_,i)=>Math.min(MAX_PAGE_GROWTH_SLOTS,additionalSlots-i*MAX_PAGE_GROWTH_SLOTS));
  counts.forEach((slots,i)=>{
   const kind=absent&&i===0?'initialize':'grow';capacity+=slots;
   const bytesAfter=pageAccountSize(capacity),rent=quote(p.rentForBytes,bytesAfter),topUp=rent>lamports?rent-lamports:0n;lamports+=topUp;
   stages.push({kind,slots,capacityAfter:capacity,bytesAfter,rentTopUpLamports:topUp});
   instructions.push(kind==='initialize'?initializeBinPage({payer:p.payer,market:m.key,pageIndex,capacity:slots}):growBinPageCapacity({payer:p.payer,binPage:key,additionalSlots:slots}));
  });
  const rentLamports=stages.reduce((n,s)=>n+s.rentTopUpLamports,0n);totalRentLamports+=rentLamports;
  if(totalRentLamports>p.maximumTotalLamports)throw Error('Estimated page rent exceeds caller budget');
  const accountAfter=absent?emptyBinPage({market:m.key,pageIndex,binStepBps:m.step,capacity:resultingCapacity,lamports}):grownBinPage(raw!,additionalSlots,lamports);
  plans.push({pageIndex,key,action:absent?'create':additionalSlots?'grow':'none',existingCapacity:absent?null:state.capacity,allocatedSlots:state.allocated,freeSlots:free,
   targetBinIds:worstIds,missingBinIds:worstMissing,releasedSlots:worstReleased,additionalSlots,basis:measured===undefined?'computed':'measured',resultingCapacity,worstCaseShift:worstShift,
   stages,bytesBefore:absent?0:raw!.data.length,bytesAfter:pageAccountSize(resultingCapacity),rentLamports,instructions,accountAfter});
 }
 return {pages:plans,instructions:plans.flatMap(r=>r.instructions),pagesCreated:plans.filter(r=>r.action==='create').length,
  totalNewSlots:plans.reduce((n,r)=>n+r.additionalSlots,0),totalRentLamports,maximumTotalLamports:p.maximumTotalLamports,
  requirement:shifts.length>1?'driftWorstCase' as const:'exact' as const,pageRentRefundable:false as const,
  reservation:false as const,requiresSimulation:true as const};
}

/** Exact position rows for an action.
 * - open/deposit/compound: rows = |held ∪ targets|; nothing is removed.
 * - move: native burns every source before funding any target (move_rows: the source loop writes each burned entry, and a zero-share write
 *   deletes the row; fund_rows runs after the loop).
 *   So the peak equals the final count: |(held − fully exited) ∪ targets|,
 *   NOT |held ∪ targets| (`preparePlacementStorage` stays conservative).
 * - partial withdrawal: rows only decrease; final = held − fully exited.
 * `exitingBinIds` are held rows that exit completely (100% move sources or a
 * removal of all shares). Under FollowActiveBin the result is the worst case
 * over the signed drift window. Targets that receive nothing at execution
 * create no row, so the actual count can only be lower than `requiredRows`. */
export function planExactPositionRows(p:{heldBinIds:number[];exitingBinIds?:number[];targetBinIds:number[];binPlacement?:BinPlacement;maxActiveBinSlippage?:number}){
 const held=[...p.heldBinIds].sort((a,b)=>a-b);sortedIds(held,'held');sortedIds(p.targetBinIds,'target');
 const exiting=new Set(p.exitingBinIds??[]),heldSet=new Set(held);
 for(const id of exiting)if(!heldSet.has(id))throw Error('Exiting bin is not held by the position');
 const survivors=held.filter(id=>!exiting.has(id)),survivorSet=new Set(survivors);
 const shifts=p.targetBinIds.length?placementShifts({...p,targetCount:p.targetBinIds.length}):[0];
 let requiredRows=survivors.length,worstCaseShift=0;
 for(const d of shifts){const rows=survivors.length+p.targetBinIds.filter(t=>!survivorSet.has(t+d)).length;if(rows>requiredRows){requiredRows=rows;worstCaseShift=d;}}
 if(requiredRows>MAX_POSITION_ROWS)throw Error(`The position would hold ${requiredRows} rows; the maximum is ${MAX_POSITION_ROWS}`);
 return {heldRows:held.length,survivingRows:survivors.length,exitingRows:held.length-survivors.length,requiredRows,newRows:requiredRows-survivors.length,worstCaseShift,
  requirement:shifts.length>1?'driftWorstCase' as const:'exact' as const};
}

/** Exact position capacity around one action, as instructions to place before
 * and after it in the same transaction:
 * - absent position: initialize_position with min(rows, 108), then <=111-row
 *   resize growths (`before`);
 * - capacity below `requiredRows`: grow by exactly the delta (`before`);
 * - capacity above `finalRows` (default `requiredRows`): shrink by exactly the
 *   spare (`after`, so the action's own row removals happen first); native
 *   refunds the exact Rent difference to `refundRecipient` (default owner).
 * Growth is funded by `payer` (default owner), which must sign. Deltas apply to
 * live capacity; a concurrent resize changes the outcome, so re-plan after one. */
export function planExactPositionStorage(p:{owner:PublicKey;market:PublicKey;positionId:bigint;existing:RentAccount|null;requiredRows:number;finalRows?:number;payer?:PublicKey;refundRecipient?:PublicKey;rentForBytes:(bytes:number)=>bigint}){
 const finalRows=p.finalRows??p.requiredRows,payer=p.payer??p.owner,refundRecipient=p.refundRecipient??p.owner;
 const target=positionAddress(p.market,p.owner,p.positionId);
 if(!Number.isInteger(p.requiredRows)||p.requiredRows<0||p.requiredRows>MAX_POSITION_ROWS||!Number.isInteger(finalRows)||finalRows<0||finalRows>MAX_POSITION_ROWS)throw Error('Invalid position row requirement');
 if(p.existing&&!p.existing.key.equals(target))throw Error('Position snapshot address mismatch');
 const absent=!p.existing||(p.existing.owner.equals(SystemProgram.programId)&&p.existing.data.length===0);
 const current=absent?null:positionAllocationCapacity(p.existing!,p.market,p.owner,p.positionId);
 const count=absent?0:p.existing!.data.readUInt16LE(80);
 if(finalRows>p.requiredRows)throw Error('Final rows cannot exceed the rows required during the action');
 const before:TransactionInstruction[]=[],after:TransactionInstruction[]=[];
 let lamports=p.existing?.lamports??0n,capacity=current??0,topUpLamports=0n,refundLamports=0n;
 const fund=(cap:number)=>{const rent=quote(p.rentForBytes,positionAccountSize(cap)),topUp=rent>lamports?rent-lamports:0n;lamports+=topUp;topUpLamports+=topUp;};
 if(absent){
  if(p.requiredRows<1)throw Error('A new position needs at least one row');
  const first=Math.min(MAX_INITIAL_POSITION_ROWS,p.requiredRows);
  before.push(buildMagpiInstruction('initialize_position',{owner:p.owner,payer,pool:p.market,position:target,system_program:SystemProgram.programId},{position_id:p.positionId,bin_capacity:first}));
  capacity=first;fund(capacity);
 }
 for(const rows of positionGrowthStages(Math.max(0,p.requiredRows-capacity))){
  capacity+=rows;fund(capacity);before.push(resizePositionCapacity(p.owner,target,rows,payer));
 }
 const capacityDuring=capacity;
 if(capacityDuring>finalRows){
  refundLamports=quote(p.rentForBytes,positionAccountSize(capacityDuring))-quote(p.rentForBytes,positionAccountSize(finalRows));
  if(refundLamports<0n)throw Error('Inconsistent rent quotes');
  after.push(resizePositionCapacity(p.owner,target,finalRows-capacityDuring,refundRecipient));
  capacity=finalRows;
 }
 const action=absent?'create':before.length&&after.length?'growAndShrink':before.length?'grow':after.length?'shrink':'none';
 return {target,action,existingCapacity:current,liveRows:count,requiredRows:p.requiredRows,finalRows,capacityDuring,capacityAfter:capacity,
  bytesDuring:positionAccountSize(capacityDuring),bytesAfter:positionAccountSize(capacity),before,after,topUpLamports,refundLamports,
  payer,refundRecipient,reservation:false as const};
}
