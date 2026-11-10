// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** One-call LP composites with rent-minimal storage. Each returns the storage
 * plan, an optional snapshot preview and ONE ordered instruction group:
 *   page create/grow -> position create/grow -> the native LP instruction -> position shrink.
 * The group must land atomically; pack several groups with packInstructionGroups,
 * which never splits a group. Nothing here signs, sends, fetches or retries.
 *
 * Placement defaults to Absolute: fixed bins need no drift allowance, so every
 * slot and row is exact. FollowActiveBin remains available; its storage is the
 * exact worst case over the signed drift window (`requirement: 'driftWorstCase'`),
 * and that allowance is not shrunk in the same transaction because the landing
 * shift is unknown when signing.
 *
 * Out of scope: associated token accounts and SOL wrapping (the SDK has no such
 * builders; add them ahead of the group). Full exit stays planOwnerExit, whose
 * close refunds the remaining position rent. Page rent is never refundable. */
import {SystemProgram,type AccountMeta,type PublicKey,type TransactionInstruction} from '@solana/web3.js';
import {buildMagpiInstruction,encodePolicy,marketAddress,vaultAddress,type Policy,buildMoveLiquidityInstruction,moveFromSnapshot,pageAddress,planShapeMove,positionAddress,previewFunding,previewMove,movePageIds,type MarketAccount,type MovePreviewRequest,type SnapshotContext,type TargetBin} from './market.js';
import {claimInstruction,type ClaimSide} from './claims.js';
import {decodeMarket,decodePosition} from './state.js';
import {placementMode,placementPageIds,type BinPlacement} from './bin-placement.js';
import {addLiquidity,planDepositDistribution,removeLiquidity,type DepositDistribution,type LpAsset} from './lp-lifecycle.js';
import {compoundFees,type CompoundFeesRequest} from './compound.js';
import {inspectPageAllocation} from './page-allocation.js';
import type {RentAccount} from './rent.js';
import {emptyBinPage,grownBinPage,marketIdentity,planExactPageStorage,planExactPositionRows,planExactPositionStorage,resizedPosition,type MarketIdentity,type PageSnapshot} from './exact-storage.js';

const FULL_FRACTION_PPM=1_000_000;
/** Coherent read of everything a preview needs besides the market and pages. */
export type PreviewContext=Omit<SnapshotContext,'market'|'pages'>;
type StorageInputs={
 owner:PublicKey;
 /** Funds page and position growth and must sign; defaults to owner. */
 payer?:PublicKey;
 market:MarketAccount;
 /** Every page the targets can touch; `account: null` when it does not exist. */
 pages:PageSnapshot[];
 rentForBytes:(bytes:number)=>bigint;
 /** Cap on page rent plus position top-up for this group (snapshot estimate). */
 maximumRentLamports:bigint;
 /** Enables the WASM preview against the planned (created/grown) accounts. */
 snapshot?:PreviewContext;
};
type DepositInputs={base:LpAsset;quote:LpAsset;tokenContext?:AccountMeta[];binPlacement?:BinPlacement;expectedActiveBinId:number;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint}&({targets:TargetBin[]}|{rows:DepositDistribution[]});

function rentSummary(pages:{totalRentLamports:bigint}|null,position:{topUpLamports:bigint;refundLamports:bigint},maximum:bigint){
 const pageLamports=pages?.totalRentLamports??0n,totalPaidLamports=pageLamports+position.topUpLamports;
 if(totalPaidLamports>maximum)throw Error('Estimated page and position rent exceeds caller budget');
 return {pageLamports,positionTopUpLamports:position.topUpLamports,positionRefundLamports:position.refundLamports,totalPaidLamports,pageRentRefundable:false as const};
}
/** A page or position address that holds only lamports (anyone can pre-fund a PDA) is absent. */
const isAbsent=(a:RentAccount|null|undefined):boolean=>!a||(a.owner.equals(SystemProgram.programId)&&a.data.length===0&&!a.executable);
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
/** Refuse to create (and pay non-refundable rent for) a page that receives no bin. */
function refuseEmptyPages(pages:{pages:{pageIndex:number;action:string;additionalSlots:number}[]}|null,targetBinIds:number[],allow:boolean|undefined){
 if(allow||!pages)return;
 for(const page of pages.pages)if(page.action==='create'&&page.additionalSlots===0){
  const ids=targetBinIds.filter(id=>Math.floor(id/256)===page.pageIndex).sort((a,b)=>a-b);
  throw Error(`Page ${page.pageIndex} would be created empty: targets ${ids[0]}..${ids.at(-1)} receive nothing at the live active bin. Drop them (an empty page still costs non-refundable rent), or pass allowEmptyPages: true`);
 }
}
function depositGroup(p:Omit<StorageInputs,'market'>&{market:MarketAccount|MarketIdentity}&DepositInputs&{positionId:bigint;position:RentAccount|null;allowUnplacedTargets?:boolean;allowEmptyPages?:boolean;refundRecipient?:PublicKey}){
 const m=marketIdentity(p.market),binPlacement=placementMode(p.binPlacement);
 const targets='targets' in p?p.targets:planDepositDistribution(p);
 const targetBinIds=targets.map(t=>t.id),payer=p.payer??p.owner;
 const livePosition=isAbsent(p.position)?null:p.position!;
 const decoded=livePosition?decodePosition(livePosition,{market:m.key,owner:p.owner,positionId:p.positionId}):null;
 const held=decoded?decoded.rows.map(r=>r.id):[];
 // Lamports-only accounts count as absent here; the storage planner still credits their lamports.
 const snapshots=new Map(p.pages.map(s=>[s.pageIndex,isAbsent(s.account)?null:s.account]));
 const rows=planExactPositionRows({heldBinIds:held,targetBinIds,binPlacement,maxActiveBinSlippage:p.maxActiveBinSlippage});
 const size=(measured?:{slots:Map<number,number>;rows:number})=>{
  const pages=planExactPageStorage({payer,market:p.market,targetBinIds,pages:p.pages,rentForBytes:p.rentForBytes,maximumTotalLamports:p.maximumRentLamports,binPlacement,maxActiveBinSlippage:p.maxActiveBinSlippage,measuredAdditionalSlots:measured?.slots});
  const position=planExactPositionStorage({owner:p.owner,payer,refundRecipient:p.refundRecipient,market:m.key,positionId:p.positionId,existing:p.position,requiredRows:measured?.rows??rows.requiredRows,rentForBytes:p.rentForBytes});
  return {pages,position};
 };
 const envelope=placementPageIds({binPlacement,expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,binStepBps:m.step,targetBinIds});
 const deposit=addLiquidity({owner:p.owner,market:m.key,positionId:p.positionId,base:p.base,quote:p.quote,tokenContext:p.tokenContext,pages:envelope.map(id=>pageAddress(m.key,id)),
  binPlacement,binStepBps:m.step,targets,expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,maximumBase:p.maximumBase,maximumQuote:p.maximumQuote});
 const fund=(pages:RentAccount[],capacity:number|null)=>{
  if(!('data' in p.market))throw Error('A preview needs the market account bytes');
  const account=livePosition&&capacity!==null?resizedPosition(livePosition,capacity):null;
  return previewFunding({...p.snapshot!,market:p.market,pages},{binPlacement,targets,expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,maximumBase:p.maximumBase,maximumQuote:p.maximumQuote,
   position:account?{owner:p.owner,positionId:p.positionId,account}:undefined});
 };
 let plan=null as ReturnType<typeof size>|null,preview:ReturnType<typeof previewFunding>|null=null,sizing:'preview'|'deterministic'='deterministic',sizingNote:string|null=null,measuredRows:number|null=null;
 if(p.snapshot&&binPlacement==='Absolute'){
  // Probe at 256-slot scratch pages, then size to exactly what the preview places.
  const scratch=envelope.map(id=>{const a=snapshots.get(id);return a?grownBinPage(a,256-a.data.readUInt16LE(44)):emptyBinPage({market:m.key,pageIndex:id,binStepBps:m.step,capacity:256});});
  const probe=fund(scratch,decoded?Math.max(decoded.capacity,rows.requiredRows):null);
  const placed=probe.rows.filter(r=>r.shares>0n).map(r=>r.id),slots=new Map<number,number>();
  for(const id of envelope){
   const a=snapshots.get(id),state=a?inspectPageAllocation(a,m.key,id,m.step):{capacity:0,allocated:0,ids:[] as number[]};
   const present=new Set(state.ids),fresh=placed.filter(b=>Math.floor(b/256)===id&&!present.has(b)).length;
   slots.set(id,Math.max(0,state.allocated+fresh-state.capacity));
  }
  const placedRows=new Set([...held,...placed]).size,measured=size({slots,rows:placedRows});
  const exact=fund(measured.pages.pages.map(r=>r.accountAfter),decoded?measured.position.capacityDuring:null);
  const same=exact.walletBaseDelta===probe.walletBaseDelta&&exact.walletQuoteDelta===probe.walletQuoteDelta&&exact.rows.length===probe.rows.length
   &&exact.rows.every((r,i)=>{const q=probe.rows[i];return r.id===q.id&&r.shares===q.shares&&r.principalBase===q.principalBase&&r.principalQuote===q.principalQuote;});
  if(same){
   refuseEmptyPages(measured.pages,targetBinIds,p.allowEmptyPages);
   plan=measured;preview=exact;sizing='preview';measuredRows=placedRows;
   if(p.maxActiveBinSlippage>0)sizingNote='Sized for the placement at the snapshot active bin; if the active bin moves within maxActiveBinSlippage before landing, placement can differ and the group fails closed (PageFull/PositionFull): re-plan';
  }
  else if(!p.allowUnplacedTargets)throw Error('Exact-capacity deposit preview differs from the probe; re-read and re-plan');
  else sizingNote='Exact-capacity preview differed; sized for every target (allowUnplacedTargets)';
 }else if(!p.snapshot&&!p.allowUnplacedTargets){
  throw Error('Deposit sizing needs a preview snapshot so targets that receive nothing do not pay rent; pass snapshot, or allowUnplacedTargets: true to size for every target');
 }
 if(!plan){
  plan=size();
  if(p.snapshot&&!preview)preview=fund(plan.pages.pages.map(r=>r.accountAfter),decoded?plan.position.capacityDuring:null);
 }
 const {pages,position}=plan;
 if(envelope.length!==pages.pages.length||envelope.some((id,i)=>pages.pages[i].pageIndex!==id))throw Error('Page envelope mismatch');
 const rent=rentSummary(pages,position,p.maximumRentLamports);
 const previewUnplacedTargets=preview?preview.rows.filter(r=>r.shares===0n).map(r=>r.id):[];
 // Under preview sizing the measured count is authoritative; otherwise the target-based bound.
 const rowPlan=measuredRows===null?rows:{...rows,requiredRows:measuredRows,newRows:measuredRows-rows.survivingRows,worstCaseShift:0,requirement:'exact' as const};
 return {instructions:[...pages.instructions,...position.before,deposit,...position.after],atomicRequired:true as const,targets,pages,rows:rowPlan,previewRows:measuredRows,position,rent,preview,sizing,sizingNote,
  /** Targets the preview places nothing in. Under preview sizing they get no slot or row. */
  previewUnplacedTargets};
}
/** Open a new position and fund it in one group: exact page slots and a
 * position with exactly the rows the deposit fills (initialize_position up to
 * 108, then resize growth in the same group), then add_liquidity.
 * Sizing (deposits): with `snapshot` and Absolute placement, the deposit is
 * previewed on 256-slot scratch pages and pages and rows are sized to the bins
 * it actually places. This follows native's rule that a bin takes a slot only
 * when it receives shares; targets that receive nothing get no slot or row.
 * A second preview at exactly those sizes must place the same amounts
 * (`sizing: 'preview'`), but it is a consistency check only: preview_funding
 * does not model page or position capacity,
 * so it cannot detect under-sizing: simulate the group. A page that does not
 * exist and would receive no bin is refused (it would cost non-refundable rent
 * for nothing): drop those targets, or pass `allowEmptyPages: true`.
 * `sizingNote` says when the sizing assumes the snapshot active bin
 * (slippage above 0). `rows.requiredRows` and `previewRows` hold
 * the measured row count under preview sizing. Without a snapshot the planner refuses unless `allowUnplacedTargets:
 * true`, which sizes for every target. FollowActiveBin uses the drift worst case.
 * If the active bin moves within the signed slippage before landing, placement
 * can differ and the group fails atomically: re-plan. */
export function planOpenPosition(p:StorageInputs&DepositInputs&{positionId:bigint;existingPosition?:RentAccount|null;allowUnplacedTargets?:boolean;allowEmptyPages?:boolean;refundRecipient?:PublicKey}){
 return depositGroup({...p,position:p.existingPosition??null});
}
/** Deposit into an existing position: pages grow by the exact shortfall and the
 * position by exactly the placed bins it does not hold; spare rows beyond that
 * are refunded by a trailing shrink. Sizing as planOpenPosition. */
export function planDeposit(p:StorageInputs&DepositInputs&{positionId:bigint;position:RentAccount;allowUnplacedTargets?:boolean;allowEmptyPages?:boolean;refundRecipient?:PublicKey}){
 if(!p.position)throw Error('Deposit requires the existing position snapshot; use planOpenPosition for a new position');
 return depositGroup(p);
}

function binShares(page:RentAccount,id:number):bigint{
 const d=page.data,offset=((id%256)+256)%256,slot=d[53+offset]||(d[52]&&d[51]===offset?256:0);
 return slot?d.readBigUInt64LE(373+138*(slot-1)+32):0n;
}
/** Native move_liquidity with exact storage, widening or narrowing:
 * page create/grow, position grow, move, position shrink, in one group.
 *
 * Native order: every source is
 * burned first; a fully burned row is deleted (zero-share `write`) and a bin whose last share is burned
 * releases its page slot (`update_existing_for_move_at_price` with
 * recycle_empty = !retain;
 * `release_slot`); a retained source that ends up with no
 * allocation releases its slot (`release_empty`) before fund_rows places any
 * target. So peak occupancy equals final occupancy, for rows and slots alike.
 *
 * Sizing:
 * - with `snapshot` and Absolute (or sync) placement: `previewMove` (the WASM
 *   runs the same burn-then-fund code)
 *   is run once on scratch pages at 256 slots to read post-move occupancy; page
 *   growth = max(0, occupancy - capacity), a created page gets exactly its
 *   occupancy, the position is grown to max(capacity, rowsAfter) before and
 *   shrunk to rowsAfter after. A second preview at exactly those capacities
 *   must reproduce the same amounts, rows and occupancy (`sizing: 'preview'`);
 *   otherwise the deterministic bound below is used and `sizingNote` says why.
 * - otherwise (`sizing: 'deterministic'`): rows = |(held - fully exited) ∪ targets|,
 *   slots = missing targets - free - slots released by sole-holder full burns
 *   (worst case over the drift window for FollowActiveBin without sync).
 * A rebalance is this one instruction, never withdraw plus re-deposit.
 * `pages` must cover movePageIds (sources and targets). Execution against a
 * changed state fails atomically (PageFull/PositionFull/resize bound): re-plan. */
export function planMove(p:StorageInputs&{position:RentAccount;request:MovePreviewRequest;refundRecipient?:PublicKey;
 /** Without `snapshot` there is no preview: storage is sized for every target, which can pay for bins that receive nothing. Required opt-in for that. */
 allowUnplacedTargets?:boolean;allowEmptyPages?:boolean}){
 const m=decodeMarket(p.market),r=p.request,payer=p.payer??p.owner;
 if(!p.snapshot&&!p.allowUnplacedTargets&&r.targets.length)throw Error('Move sizing needs a preview snapshot so targets that receive nothing do not pay rent; pass snapshot, or allowUnplacedTargets: true to size for every target');
 const decoded=decodePosition(p.position,{market:m.key,owner:p.owner,positionId:r.positionId});
 const held=new Map(decoded.rows.map(row=>[row.id,row.shares]));
 for(const s of r.sources)if(!held.has(s.id))throw Error(`Source bin ${s.id} is not held by the position`);
 const exiting=r.sources.filter(s=>s.fractionPpm===FULL_FRACTION_PPM).map(s=>s.id);
 const envelope=movePageIds({...r,market:p.market,binStepBps:m.step});
 // `raw` keeps a lamports-only account so its lamports are credited; `snapshots` treats it as absent.
 const snapshots=new Map<number,RentAccount|null>(),raw=new Map<number,RentAccount|null>();
 for(const s of p.pages){if(snapshots.has(s.pageIndex))throw Error('Duplicate page snapshot');if(!envelope.includes(s.pageIndex))throw Error(`Unexpected page snapshot ${s.pageIndex}: not a source, target or sync-path page of this move`);raw.set(s.pageIndex,s.account);snapshots.set(s.pageIndex,isAbsent(s.account)?null:s.account);}
 for(const id of envelope)if(!snapshots.has(id))throw Error(`Missing snapshot for page ${id}; pass account null when the page does not exist`);
 const released=exiting.filter(id=>{
  const page=snapshots.get(Math.floor(id/256));
  if(!page)throw Error(`Source page ${Math.floor(id/256)} is missing`);
  inspectPageAllocation(page,m.key,Math.floor(id/256),m.step);
  return binShares(page,id)===held.get(id);
 });
 // Sync resolves Follow destinations once, to the signed sync target: storage is exact there.
 const sync=r.sync,mode=placementMode(r.binPlacement);
 const shift=sync&&mode==='FollowActiveBin'?sync.targetActiveBinId-r.expectedActiveBinId:0;
 const targetBinIds=r.targets.map(t=>t.id+shift),storageMode:BinPlacement=sync?'Absolute':mode;
 const touched=new Set(targetBinIds.length?placementPageIds({binPlacement:storageMode,expectedActiveBinId:r.expectedActiveBinId,maxActiveBinSlippage:r.maxActiveBinSlippage,binStepBps:m.step,targetBinIds}):[]);
 const rowPlan=planExactPositionRows({heldBinIds:[...held.keys()],exitingBinIds:exiting,targetBinIds,binPlacement:storageMode,maxActiveBinSlippage:r.maxActiveBinSlippage});
 const size=(measured?:{slots:Map<number,number>;rows:number})=>{
  const pages=targetBinIds.length?planExactPageStorage({payer,market:p.market,targetBinIds,pages:[...raw].filter(([id])=>touched.has(id)).map(([pageIndex,account])=>({pageIndex,account})),
   rentForBytes:p.rentForBytes,maximumTotalLamports:p.maximumRentLamports,binPlacement:storageMode,maxActiveBinSlippage:r.maxActiveBinSlippage,releasedBinIds:released,measuredAdditionalSlots:measured?.slots}):null;
  const position=planExactPositionStorage({owner:p.owner,payer,refundRecipient:p.refundRecipient,market:m.key,positionId:r.positionId,existing:p.position,requiredRows:measured?.rows??rowPlan.requiredRows,rentForBytes:p.rentForBytes});
  const after=envelope.map(id=>pages?.pages.find(x=>x.pageIndex===id)?.accountAfter??snapshots.get(id));
  if(after.some(a=>!a))throw Error('A move page outside the target envelope does not exist');
  return {pages,position,after:after as RentAccount[]};
 };
 const ctx=(pages:RentAccount[])=>({...p.snapshot!,market:p.market,pages});
 const occupancy=(preview:{pagesAfter:{id:number;data:Buffer}[]})=>new Map(preview.pagesAfter.map(x=>[x.id,x.data.readUInt16LE(46)]));
 // The deterministic bound is the fallback; its own refusals (256-slot maximum, rent
 // budget) must not block a move whose measured need is smaller.
 let plan:ReturnType<typeof size>|null=null,deterministicError:unknown=null;
 try{plan=size();}catch(e){deterministicError=e;}
 let sizing:'preview'|'deterministic'='deterministic',sizingNote:string|null=null,rowsMeasured:number|null=null;
 let move:TransactionInstruction,preview:ReturnType<typeof moveFromSnapshot>['preview']|null=null;
 if(p.snapshot&&storageMode==='Absolute'){
  try{
   const scratch=envelope.map(id=>{const a=snapshots.get(id);return a?grownBinPage(a,256-a.data.readUInt16LE(44)):emptyBinPage({market:m.key,pageIndex:id,binStepBps:m.step,capacity:256});});
   const probe=previewMove(ctx(scratch),p.owner,resizedPosition(p.position,Math.max(decoded.capacity,rowPlan.requiredRows)),r);
   const occupied=occupancy(probe),rowsAfter=probe.positionAfter.readUInt16LE(80),slots=new Map<number,number>();
   for(const id of touched){const a=snapshots.get(id)!,capacity=a?a.data.readUInt16LE(44):0;slots.set(id,Math.max(0,occupied.get(id)!-capacity));}
   const measured=size({slots,rows:rowsAfter});
   const bound=plan;
   if(bound&&(rowsAfter>rowPlan.requiredRows||[...slots].some(([id,n])=>n>(bound.pages!.pages.find(x=>x.pageIndex===id)!.additionalSlots))))throw Error('Preview exceeds the deterministic bound');
   const built=moveFromSnapshot(ctx(measured.after),p.owner,resizedPosition(p.position,measured.position.capacityDuring),r);
   const keys=['baseWithdrawn','quoteWithdrawn','baseMoved','quoteMoved','baseParked','quoteParked','baseFeesCompounded','quoteFeesCompounded'] as const;
   const again=occupancy(built.preview);
   if(keys.some(k=>built.preview[k]!==probe[k])||built.preview.positionAfter.readUInt16LE(80)!==rowsAfter||[...occupied].some(([id,n])=>again.get(id)!==n))throw Error('Exact-capacity preview differs from the probe');
   refuseEmptyPages(measured.pages,targetBinIds,p.allowEmptyPages);
   plan=measured;sizing='preview';move=built.instruction;preview=built.preview;rowsMeasured=rowsAfter;
  }catch(e){
   if(/would be created empty/.test(message(e)))throw e;
   sizingNote=`Preview sizing unavailable (${message(e)}); using the deterministic bound`;
  }
 }
 if(!plan)throw deterministicError instanceof Error?deterministicError:Error(message(deterministicError));
 if(!preview&&p.snapshot){
  let built;
  try{built=moveFromSnapshot(ctx(plan.after),p.owner,resizedPosition(p.position,plan.position.capacityDuring),r);}
  catch(e){throw Error(`The move does not preview against this snapshot: ${message(e)}`);}
  move=built.instruction;preview=built.preview;
  if(preview.positionAfter.readUInt16LE(80)>plan.position.capacityAfter)throw Error('Preview needs more rows than planned; re-read and re-plan');
 }else if(!p.snapshot)move=buildMoveLiquidityInstruction(m.key,p.owner,p.position.key,r,envelope.map(id=>pageAddress(m.key,id)));
 if(sizing==='preview'&&!sync&&r.maxActiveBinSlippage>0)sizingNote='Sized for the placement at the snapshot active bin; if the active bin moves within maxActiveBinSlippage before landing, placement can differ and the group fails closed (PageFull/PositionFull): re-plan';
 const rent=rentSummary(plan.pages,plan.position,p.maximumRentLamports);
 // Under preview sizing the measured row count is authoritative.
 const rows=rowsMeasured===null?rowPlan:{...rowPlan,requiredRows:rowsMeasured,newRows:Math.max(0,rowsMeasured-rowPlan.survivingRows),worstCaseShift:0,requirement:'exact' as const};
 return {instructions:[...(plan.pages?.instructions??[]),...plan.position.before,move!,...plan.position.after],atomicRequired:true as const,
  pages:plan.pages,rows,position:plan.position,rent,releasedPageSlots:released,sizing,sizingNote,preview,previewRows:preview?preview.positionAfter.readUInt16LE(80):null};
}

/** Re-centre (or re-range) a whole position with ONE native move_liquidity:
 * every held row is burned at 100% and re-laid over `targetBinIds` by `shape`.
 *
 * With `syncActiveBinId` the same instruction also moves the pool's active bin
 * to that bin (a synchronized move): native burns the sources first, proves the
 * inclusive cursor path from the live active bin to the target clear of the
 * asset a swap in that direction would fill, sets the active bin and allocates
 * the targets around it. A solo LP whose pool price went stale re-prices the
 * whole position without leaving a stale quote for an arbitrageur, and without
 * any token transfer. A standalone sync_active_bin cannot do this for a
 * position that straddles the active bin: its own bids and asks block the path.
 * Sync requires the exact live active bin (`expectedActiveBinId`, no slippage):
 * a swap that lands first fails the move closed; re-read and re-plan. The
 * target bin is the caller's price view (for example `idFromUnitPrice` of a
 * venue's fee-free mid price), never an oracle guarantee.
 *
 * Storage is planMove's: pages created or grown by the exact shortfall
 * (including a target page that does not exist yet), the position grown before
 * and shrunk after to exactly the rows left, all in the one group. `pages`
 * must cover `movePageIds` for the returned request; call this once with the
 * pages you have, and on `Missing snapshot for page N` add that page (null when
 * it does not exist). Without `syncActiveBinId` this is an ordinary Absolute
 * re-range with `maxActiveBinSlippage` drift tolerance (default 0). */
export function planRecentre(p:StorageInputs&{position:RentAccount;positionId:bigint;expectedActiveBinId:number;targetBinIds:number[];shape:0|1|2|3;
 syncActiveBinId?:number;maxActiveBinSlippage?:number;compoundFees?:boolean;refundRecipient?:PublicKey;allowUnplacedTargets?:boolean;allowEmptyPages?:boolean}){
 const m=decodeMarket(p.market);
 const held=decodePosition(p.position,{market:m.key,owner:p.owner,positionId:p.positionId}).rows.map(r=>r.id).sort((a,b)=>a-b);
 if(!held.length)throw Error('The position holds no rows to move; deposit instead');
 const sync=p.syncActiveBinId===undefined?undefined:{targetActiveBinId:p.syncActiveBinId};
 if(sync&&p.maxActiveBinSlippage)throw Error('A synchronized move takes the exact expected active bin; omit maxActiveBinSlippage');
 const shaped=planShapeMove({...(sync?{sync}:{}),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:0,active:p.expectedActiveBinId,
  sourceIds:held,targetIds:p.targetBinIds,fractionPpm:FULL_FRACTION_PPM,shape:p.shape});
 const request:MovePreviewRequest={...(sync?{sync}:{}),positionId:p.positionId,expectedActiveBinId:shaped.expectedActiveBinId,
  maxActiveBinSlippage:sync?0:(p.maxActiveBinSlippage??0),sources:shaped.sources,targets:shaped.targets,
  compoundFees:p.compoundFees??false,minBaseRedeployed:0n,minQuoteRedeployed:0n};
 return {...planMove({...p,request}),request};
}

/** Settle earned swap fees in one group, with no token leaving the vaults for
 * the compounded part: `compound_fees` first (the fees earned in
 * `compound.sourceBinIds` become principal over `compound.targets`), then
 * `claim_swap_fee` (the fees of `claim.ids`, plus any retained credit, are paid
 * to the owner's token accounts). Compound runs first, so a claim over the same
 * bins pays only what was not compounded. Either part may be omitted.
 * Storage is exact: compounding into bins the position already holds needs no
 * page slot and no row (the common case, zero rent); new target bins grow pages
 * and the position by exactly the shortfall. The claim's pages are attached
 * automatically. There is no native preview for either verb: value the
 * position (previewSelectedOwner) before and after, and simulate the group. */
export function planSettleFees(p:Omit<StorageInputs,'snapshot'|'pages'>&{positionId:bigint;position:RentAccount;base:LpAsset;quote:LpAsset;tokenContext?:AccountMeta[];
 /** Pages the compound targets can touch (`account: null` when absent); not needed for a claim-only plan. */
 pages?:PageSnapshot[];
 compound?:{sourceBinIds:number[];targets:TargetBin[];expectedActiveBinId:number;maxActiveBinSlippage:number;binPlacement?:BinPlacement;minBaseCompounded?:bigint;minQuoteCompounded?:bigint;allowUnplacedTargets?:boolean};
 claim?:{ids:number[]|'held';side?:ClaimSide;maximumBase?:bigint;maximumQuote?:bigint};refundRecipient?:PublicKey}){
 if(!p.compound&&!p.claim)throw Error('Nothing to settle: give compound and/or claim');
 const m=decodeMarket(p.market),held=decodePosition(p.position,{market:m.key,owner:p.owner,positionId:p.positionId}).rows.map(r=>r.id).sort((a,b)=>a-b);
 const heldSet=new Set(held);
 const compound=p.compound?planCompound({owner:p.owner,payer:p.payer,market:p.market,pages:p.pages??[],rentForBytes:p.rentForBytes,maximumRentLamports:p.maximumRentLamports,
  pool:m.key,positionId:p.positionId,position:p.position,refundRecipient:p.refundRecipient,binPlacement:p.compound.binPlacement,allowUnplacedTargets:p.compound.allowUnplacedTargets,
  sourceBinIds:p.compound.sourceBinIds,targets:p.compound.targets,expectedActiveBinId:p.compound.expectedActiveBinId,maxActiveBinSlippage:p.compound.maxActiveBinSlippage,
  minBaseCompounded:p.compound.minBaseCompounded??0n,minQuoteCompounded:p.compound.minQuoteCompounded??0n}):null;
 if(p.compound)for(const id of p.compound.sourceBinIds)if(!heldSet.has(id))throw Error(`Compound source bin ${id} is not held by the position`);
 let claim:TransactionInstruction|null=null,claimIds:number[]=[];
 if(p.claim){
  claimIds=p.claim.ids==='held'?held:[...p.claim.ids];
  for(const id of claimIds)if(!heldSet.has(id))throw Error(`Claim bin ${id} is not held by the position`);
  claim=claimInstruction({accounts:{owner:p.owner,pool:m.key,position:positionAddress(m.key,p.owner,p.positionId),base_vault:p.base.vault,quote_vault:p.quote.vault,
   user_base_token_account:p.base.recipient,user_quote_token_account:p.quote.recipient,base_token_program:p.base.program,quote_token_program:p.quote.program},
   ids:claimIds,side:p.claim.side,maximumBase:p.claim.maximumBase,maximumQuote:p.claim.maximumQuote,remainingAccounts:p.tokenContext});
 }
 const rent=compound?compound.rent:{pageLamports:0n,positionTopUpLamports:0n,positionRefundLamports:0n,totalPaidLamports:0n,pageRentRefundable:false as const};
 return {instructions:[...(compound?.instructions??[]),...(claim?[claim]:[])],atomicRequired:true as const,order:[...(compound?['compound_fees' as const]:[]),...(claim?['claim_swap_fee' as const]:[])],
  compound,claimIds,rent,preview:null};
}

/** Partial withdrawal, then a trailing shrink to exactly the rows that remain:
 * it refunds every spare row, both the rows the withdrawal deletes (full share
 * balance removed) and any capacity that was already unused. Page slots a
 * last-shareholder exit frees stay with the page (no page refund). Use
 * planOwnerExit to withdraw everything and close the position. */
export function planPartialWithdraw(p:{owner:PublicKey;market:PublicKey;positionId:bigint;base:LpAsset;quote:LpAsset;pages:PublicKey[];tokenContext?:AccountMeta[];
 rows:{id:number;shares:bigint}[];principalCreditBase?:bigint;principalCreditQuote?:bigint;minimumNetBase:bigint;minimumNetQuote:bigint;
 position:RentAccount;rentForBytes:(bytes:number)=>bigint;refundRecipient?:PublicKey}){
 const decoded=decodePosition(p.position,{market:p.market,owner:p.owner,positionId:p.positionId}),held=new Map(decoded.rows.map(r=>[r.id,r.shares]));
 for(const r of p.rows){const h=held.get(r.id);if(h===undefined||r.shares>h)throw Error(`Withdrawal of bin ${r.id} exceeds the position's shares`);}
 const exiting=p.rows.filter(r=>r.shares===held.get(r.id)).map(r=>r.id);
 const rows=planExactPositionRows({heldBinIds:[...held.keys()],exitingBinIds:exiting,targetBinIds:[]});
 const {position:_position,rentForBytes,refundRecipient,...request}=p;
 const removal=removeLiquidity(request);
 const position=planExactPositionStorage({owner:p.owner,market:p.market,positionId:p.positionId,existing:p.position,requiredRows:decoded.count,finalRows:rows.requiredRows,refundRecipient,rentForBytes});
 return {instructions:[...removal.instructions,...position.after],atomicRequired:true as const,rows,position,
  rent:{pageLamports:0n,positionTopUpLamports:0n,positionRefundLamports:position.refundLamports,totalPaidLamports:0n,pageRentRefundable:false as const}};
}

/** compound_fees with exact storage: pages and position grow only for target
 * bins not already held/present; spare position rows are refunded after. The
 * SDK has no compound preview; simulate the group before signing. */
export function planCompound(p:Omit<StorageInputs,'snapshot'>&CompoundFeesRequest&{position:RentAccount;refundRecipient?:PublicKey;
 /** compound_fees has no preview, so new target bins are sized for every target and can pay for bins that receive nothing. Required opt-in for any growth; compounding into held bins with allocated slots needs none. */
 allowUnplacedTargets?:boolean}){
 const m=decodeMarket(p.market),payer=p.payer??p.owner,binPlacement=placementMode(p.binPlacement);
 if(!p.pool.equals(m.key))throw Error('Compound pool differs from the market snapshot');
 const held=decodePosition(p.position,{market:m.key,owner:p.owner,positionId:p.positionId}).rows.map(r=>r.id),targetBinIds=p.targets.map(t=>t.id);
 const pages=planExactPageStorage({payer,market:p.market,targetBinIds,pages:p.pages,rentForBytes:p.rentForBytes,maximumTotalLamports:p.maximumRentLamports,binPlacement,maxActiveBinSlippage:p.maxActiveBinSlippage});
 const rows=planExactPositionRows({heldBinIds:held,targetBinIds,binPlacement,maxActiveBinSlippage:p.maxActiveBinSlippage});
 const position=planExactPositionStorage({owner:p.owner,payer,refundRecipient:p.refundRecipient,market:m.key,positionId:p.positionId,existing:p.position,requiredRows:rows.requiredRows,rentForBytes:p.rentForBytes});
 const rent=rentSummary(pages,position,p.maximumRentLamports);
 if(!p.allowUnplacedTargets&&(pages.instructions.length>0||position.before.length>0))throw Error('Compounding into bins the position does not hold buys page slots or rows for every such target, and compound_fees has no preview to show which receive credit. Compound into held bins, or pass allowUnplacedTargets: true');
 const {market:_m,position:_p,pages:_pages,payer:_payer,rentForBytes:_r,maximumRentLamports:_x,refundRecipient:_f,allowUnplacedTargets:_a,...request}=p;
 const compound=compoundFees({...request,binStepBps:p.binStepBps??m.step});
 return {instructions:[...pages.instructions,...position.before,compound,...position.after],atomicRequired:true as const,pages,rows,position,rent,sizing:'deterministic' as const,preview:null};
}

/** Launch in one plan: initialize_pool, then the exact pages, position and
 * deposit of planOpenPosition, returned as instruction groups for
 * packInstructionGroups (P1: pool + one 25-slot page + 25-row position + deposit
 * fit one transaction). The pool does not exist yet, so there is no preview: in
 * an empty pool a bin above the initial active bin can take only base, below it
 * only quote, and the active bin either; targets the budgets cannot fund are
 * refused rather than paid for. Per-bin minimum/entry-floor skips are not
 * modelled: simulate the packed transaction. This is a pure builder; use
 * createMarketInstruction (creation.ts) for mint, badge and anchor validation,
 * and pass its anchor/badge accounts as `poolRemainingAccounts`. The
 * launch-setup journal is unchanged. */
export function planLaunch(p:{
 /** The owner's token accounts and token programs. The pool's vaults are derived
  * here from the new market address; a `vault` that differs is refused. */
 base:Omit<LpAsset,'vault'>&{vault?:PublicKey};quote:Omit<LpAsset,'vault'>&{vault?:PublicKey};
 tokenContext?:AccountMeta[];binPlacement?:BinPlacement;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint}&({targets:TargetBin[]}|{rows:DepositDistribution[]})&{owner:PublicKey;payer?:PublicKey;positionId:bigint;
 baseMint:PublicKey;quoteMint:PublicKey;baseTokenProgram:PublicKey;quoteTokenProgram:PublicKey;binStepBps:number;minFeeRatePpb:number;feePolicy:Policy;initialActiveBinId:number;
 poolRemainingAccounts?:AccountMeta[];rentForBytes:(bytes:number)=>bigint;maximumRentLamports:bigint}){
 if(Buffer.compare(p.baseMint.toBuffer(),p.quoteMint.toBuffer())>=0)throw Error('Base mint must sort before quote mint (canonical pool order)');
 // The pool is created in the same plan at a known active bin: nothing to follow.
 if(placementMode(p.binPlacement)!=='Absolute')throw Error('A launch uses Absolute placement: the initial active bin is set by this plan');
 const key=marketAddress(p.baseMint,p.quoteMint,p.binStepBps,p.minFeeRatePpb,p.feePolicy),payer=p.payer??p.owner,active=p.initialActiveBinId;
 const baseVault=vaultAddress(key,p.baseMint),quoteVault=vaultAddress(key,p.quoteMint);
 if(!p.base.mint.equals(p.baseMint)||!p.quote.mint.equals(p.quoteMint))throw Error('Launch assets must be the pool mints in canonical order');
 if((p.base.vault&&!p.base.vault.equals(baseVault))||(p.quote.vault&&!p.quote.vault.equals(quoteVault)))throw Error('Launch vaults are derived from the new market; omit them');
 const base:LpAsset={...p.base,vault:baseVault},quoteAsset:LpAsset={...p.quote,vault:quoteVault};
 const pool=buildMagpiInstruction('initialize_pool',{payer,base_mint:p.baseMint,quote_mint:p.quoteMint,pool:key,base_vault:baseVault,quote_vault:quoteVault,
  base_token_program:p.baseTokenProgram,quote_token_program:p.quoteTokenProgram,system_program:SystemProgram.programId},
  {args:{initial_active_bin_id:active,bin_step_bps:p.binStepBps,min_fee_rate_ppb:p.minFeeRatePpb,fee_policy:encodePolicy(p.feePolicy,p.minFeeRatePpb)}},p.poolRemainingAccounts??[]);
 const targets='targets' in p?p.targets:planDepositDistribution({rows:p.rows,expectedActiveBinId:active,maximumBase:p.maximumBase,maximumQuote:p.maximumQuote});
 const hasBase=p.maximumBase>0n,hasQuote=p.maximumQuote>0n;
 const unfunded=targets.filter(t=>t.id>active?!hasBase:t.id<active?!hasQuote:!(hasBase||hasQuote)).map(t=>t.id);
 if(unfunded.length)throw Error(`Targets ${unfunded.join(',')} receive nothing in an empty pool with these budgets; drop them`);
 const envelope=placementPageIds({binPlacement:p.binPlacement,expectedActiveBinId:active,maxActiveBinSlippage:p.maxActiveBinSlippage,binStepBps:p.binStepBps,targetBinIds:targets.map(t=>t.id)});
 const {rows:_rows,...rest}=p as typeof p&{rows?:DepositDistribution[]};
 const open=depositGroup({...rest,base,quote:quoteAsset,payer,targets,expectedActiveBinId:active,market:{key,binStepBps:p.binStepBps},pages:envelope.map(pageIndex=>({pageIndex,account:null})),position:null,allowUnplacedTargets:true});
 return {market:key,baseVault,quoteVault,pool,open,groups:[[pool],open.instructions],instructions:[pool,...open.instructions],
  /** The pool group must land before the open group. They normally pack into one
   * transaction; when the packet forces two, send them in order. */
  atomicRequired:false as const,orderedGroups:true as const};
}
