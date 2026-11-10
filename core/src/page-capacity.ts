// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Snapshot-based incremental capacity planning. No reservation or execution-time
 * exactness is promised; concurrent LPs may consume free slots or grow the page. */
import {ComputeBudgetProgram,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {pageAddress,priceQ64,buildMagpiInstruction,decodeInstruction,decodePairs,type MarketAccount} from './market.js';
import {decodeMarket} from './state.js';
import {inspectPageAllocation} from './page-allocation.js';
import type {RentAccount} from './rent.js';
import {placementPageIds,type BinPlacement} from './bin-placement.js';
import {MAGPI_IDL} from './idl.js';
import {initializeBinPage,pageCreationStages} from './exact-storage.js';
const atom=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
export function growBinPageCapacity(p:{payer:PublicKey;binPage:PublicKey;additionalSlots:number}):TransactionInstruction {
 if(!Number.isInteger(p.additionalSlots)||p.additionalSlots<0||p.additionalSlots>74)throw Error('Page growth must be 0..74 slots per instruction');
 return buildMagpiInstruction('grow_bin_page_capacity',{payer:p.payer,bin_page:p.binPage,system_program:SystemProgram.programId},{additional_slots:p.additionalSlots});
}
export function pageGrowthStages(additionalSlots:number):number[]{
 if(!Number.isInteger(additionalSlots)||additionalSlots<0||additionalSlots>256)throw Error('Invalid total page growth');
 const stages:number[]=[];for(let left=additionalSlots;left>0;left-=74)stages.push(Math.min(74,left));return stages;
}
/** `extraSlotsPerPage` is explicit spare capacity paid by this caller, never a
 * hidden safety margin. Existing free slots are deducted only from the snapshot.
 * Follow destinations are resolved at the observed cursor; the full signed page
 * envelope must still be supplied. Cursor movement can require refreshing this plan.
 * Envelope pages without a snapshot are refused unless `initializeMissingPages: true`, which creates them in the same
 * transaction with exactly its missing bins (plus any explicit allowance):
 * initialize_bin_page up to 71 slots, then <=74-slot growths. An absent Follow
 * envelope page that receives no destination at the observed cursor is refused:
 * plan its drift worst case with planExactPageStorage instead of guessing.
 * A page created concurrently makes initialize_bin_page fail atomically: re-plan. */
export function planAtomicLiquidityPageCapacity(p:{payer:PublicKey;instruction:TransactionInstruction;market:MarketAccount;existing:RentAccount[];rentForBytes:(bytes:number)=>bigint;maximumTotalLamports:bigint;extraSlotsPerPage?:number;recentBlockhash?:string;initializeMissingPages?:boolean;
 /** Position resize (or other) instructions that belong in the same transaction:
  * order is page preparation, beforeLiquidity, the LP instruction, afterLiquidity. */
 extraInstructions?:{beforeLiquidity?:TransactionInstruction[];afterLiquidity?:TransactionInstruction[]};
 /** Count the setComputeUnitLimit/Price pair in the packet check. */
 reserveComputeBudget?:boolean}){
 if(!p.instruction.programId.equals(new PublicKey(MAGPI_IDL.address)))throw Error('Expected native Magpi consuming instruction');
 const decoded=decodeInstruction(p.instruction.data);
 if(!['add_liquidity','move_liquidity','compound_fees'].includes(decoded.name))throw Error('Expected add, move or compound');
 const extra=p.extraSlotsPerPage??0;
 if(!Number.isInteger(extra)||extra<0||extra>256||!atom(p.maximumTotalLamports))throw Error('Invalid extra slots or rent budget');
 const m=decodeMarket(p.market),args=decoded.args.args as Record<string,unknown>;
 const def=MAGPI_IDL.instructions.find(i=>i.name===decoded.name)!,pool=p.instruction.keys[def.accounts.findIndex(a=>a.name==='pool')]?.pubkey;
 if(!pool?.equals(m.key))throw Error('Consuming pool differs from authenticated market');
 const wire=Buffer.from(args.target_bins as Uint8Array),raw=decoded.name==='move_liquidity'&&!wire.length?[]:decodePairs(wire).map(r=>r.id);
 const expected=Number(args.expected_active_bin_id),drift=Number(args.max_active_bin_slippage),mode=args.bin_placement as BinPlacement;
 if(Math.abs(m.active-expected)>drift)throw Error('Snapshot active bin exceeds signed slippage');
 const sync=args.sync as {target_active_bin_id:bigint}|null|undefined,active=sync?Number(sync.target_active_bin_id):m.active;
 if(sync&&m.active!==expected)throw Error('Sync requires exact expected active');
 priceQ64(active,m.step);raw.forEach(id=>priceQ64(id,m.step));
 const targets=raw.map(id=>id+(mode==='FollowActiveBin'?active-expected:0));targets.forEach(id=>priceQ64(id,m.step));
 const envelope=raw.length?placementPageIds({binPlacement:mode,expectedActiveBinId:expected,maxActiveBinSlippage:sync?0:drift,binStepBps:m.step,targetBinIds:sync?targets:raw}):[];
 const snapshots=new Map<string,RentAccount>();
 for(const a of p.existing){if(snapshots.has(a.key.toBase58()))throw Error('Duplicate page snapshot');snapshots.set(a.key.toBase58(),a);}
 const pages:{pageIndex:number;key:PublicKey;targetBinIds:number[];missingBinIds:number[];existingCapacity:number;freeSlots:number;snapshotShortfall:number;extraSlots:number;additionalSlots:number;resultingCapacity:number;estimatedRent:bigint;stages:number[];created:boolean}[]=[],preparation:TransactionInstruction[]=[];let totalLamports=0n,totalAdditionalSlots=0;
 for(const pageIndex of envelope){
  const key=pageAddress(m.key,pageIndex),a=snapshots.get(key.toBase58());
  if(!a&&p.initializeMissingPages!==true)throw Error(`Page ${pageIndex} has no snapshot. Fetch it; if it does not exist, pass initializeMissingPages: true to create it in the same transaction (a missing snapshot is never assumed to mean an absent page)`);
  snapshots.delete(key.toBase58());
  if(!p.instruction.keys.some(k=>k.pubkey.equals(key)&&k.isWritable))throw Error('Consuming instruction lacks writable target page');
  const ids=targets.filter(id=>Math.floor(id/256)===pageIndex);
  if(!a){
   if(!ids.length)throw Error(`Absent page ${pageIndex} receives no destination at the observed cursor; plan its drift worst case with planExactPageStorage`);
   const additionalSlots=ids.length+extra;
   if(additionalSlots>256)throw Error('Requested incremental page capacity exceeds 256; reduce allowance or replan');
   const stages=pageCreationStages(additionalSlots);let running=0,lamports=0n,estimatedRent=0n;
   stages.forEach((n,i)=>{running+=n;const rent=p.rentForBytes(373+138*running);if(!atom(rent)||rent===0n)throw Error('Invalid rent quote');const topup=rent>lamports?rent-lamports:0n;estimatedRent+=topup;lamports+=topup;preparation.push(i===0?initializeBinPage({payer:p.payer,market:m.key,pageIndex,capacity:n}):growBinPageCapacity({payer:p.payer,binPage:key,additionalSlots:n}));});
   totalLamports+=estimatedRent;totalAdditionalSlots+=additionalSlots;
   if(totalLamports>p.maximumTotalLamports)throw Error('Estimated shared rent exceeds caller budget');
   pages.push({pageIndex,key,targetBinIds:ids,missingBinIds:ids,existingCapacity:0,freeSlots:0,snapshotShortfall:ids.length,extraSlots:extra,additionalSlots,resultingCapacity:additionalSlots,estimatedRent,stages,created:true});
   continue;
  }
  const state=inspectPageAllocation(a,m.key,pageIndex,m.step),present=new Set(state.ids),missing=ids.filter(id=>!present.has(id));
  const freeSlots=state.capacity-state.allocated,snapshotShortfall=Math.max(0,missing.length-freeSlots);
  const allowance=ids.length?extra:0,additionalSlots=snapshotShortfall+allowance,capacity=state.capacity+additionalSlots;
  if(capacity>256)throw Error('Requested incremental page capacity exceeds 256; reduce allowance or replan');
  const stages=pageGrowthStages(additionalSlots);let running=state.capacity,lamports=a.lamports,estimatedRent=0n;
  for(const n of stages){running+=n;const rent=p.rentForBytes(373+138*running);if(!atom(rent)||rent===0n)throw Error('Invalid rent quote');const topup=rent>lamports?rent-lamports:0n;estimatedRent+=topup;lamports+=topup;preparation.push(growBinPageCapacity({payer:p.payer,binPage:key,additionalSlots:n}));}
  totalLamports+=estimatedRent;totalAdditionalSlots+=additionalSlots;
  if(totalLamports>p.maximumTotalLamports)throw Error('Estimated shared rent exceeds caller budget');
  pages.push({pageIndex,key,targetBinIds:ids,missingBinIds:missing,existingCapacity:state.capacity,freeSlots,snapshotShortfall,extraSlots:allowance,additionalSlots,resultingCapacity:capacity,estimatedRent,stages,created:false});
 }
 if(snapshots.size)throw Error('Unexpected page snapshot');
 const ordered=[...preparation,...(p.extraInstructions?.beforeLiquidity??[]),p.instruction,...(p.extraInstructions?.afterLiquidity??[])];
 const transaction=new Transaction({feePayer:p.payer,recentBlockhash:p.recentBlockhash??PublicKey.default.toBase58()}).add(...ordered);
 // Size check includes the compute-budget pair the sender will add when requested.
 const measured=p.reserveComputeBudget?new Transaction({feePayer:p.payer,recentBlockhash:p.recentBlockhash??PublicKey.default.toBase58()}).add(ComputeBudgetProgram.setComputeUnitLimit({units:1_400_000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:1}),...ordered):transaction;
 let bytes:number;try{bytes=measured.serialize({requireAllSignatures:false,verifySignatures:false}).length;}catch{throw Error('Atomic growth and liquidity exceed legacy transaction limits; do not split');}
 if(bytes>1232)throw Error('Atomic growth and liquidity exceed legacy packet limit; do not split');
 return {transaction,preparation,pages,totalAdditionalSlots,estimatedTotalLamports:totalLamports,maximumTotalLamports:p.maximumTotalLamports,signedTransactionBytes:bytes,atomic:true as const,reservation:false as const,requiresSimulation:true as const,rentBudgetIsSnapshotEstimate:true as const};
}
