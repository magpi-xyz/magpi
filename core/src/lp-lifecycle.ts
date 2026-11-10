// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {refreshDestinationPlan,placementMode,placementPageIds,type BinPlacement} from './bin-placement.js';
import {rejectLegacyLiquidityParameters} from './instruction-params.js';
/** Familiar LP intents. Never sends, retries, relaxes minima or splits a transaction. */
import {PublicKey,SystemProgram,type AccountMeta,type TransactionInstruction} from '@solana/web3.js';
import {MAX_WEIGHT,pageAddress,positionAddress,buildMagpiInstruction,encodeRemovalBins,encodeTargetBins,previewFunding,type MarketAccount,type SnapshotContext,type TargetBin} from './market.js';
export type LpAsset={mint:PublicKey;vault:PublicKey;recipient:PublicKey;program:PublicKey};
export type LpPositionContext={owner:PublicKey;market:PublicKey;positionId:bigint;base:LpAsset;quote:LpAsset;pages:PublicKey[];tokenContext?:AccountMeta[]};
export type RemoveLiquidityPlan={
 /** Submit together using the existing envelope builder; re-plan if it cannot fit. */
 instructions:TransactionInstruction[];atomicRequired:true;
};
/** Ordinary removal pays directly without claiming position fees. `rows` burn exact shares; `principalCredit*` draws that
 * much principal credit (the lesser of balance and request; ALL draws
 * everything) in the same payout. Rows may be empty for a credit-only
 * withdrawal; a request with no rows and no draw is rejected. Only assets that
 * are paid are validated: position bins holding a single asset exit even while the other
 * asset cannot transfer. A mixed-bin share can first be parked with a
 * move_liquidity whose targets are empty. */
export function removeLiquidity(p:LpPositionContext & {
 rows:{id:number;shares:bigint}[];principalCreditBase?:bigint;principalCreditQuote?:bigint;minimumNetBase:bigint;minimumNetQuote:bigint;
}):RemoveLiquidityPlan{
 rejectLegacyLiquidityParameters(p);
 const valid=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
 if(!valid(p.minimumNetBase)||!valid(p.minimumNetQuote))throw Error('Explicit u64 withdrawal minima required');
 const creditBase=p.principalCreditBase??0n,creditQuote=p.principalCreditQuote??0n;
 if(!valid(creditBase)||!valid(creditQuote))throw Error('Invalid principal credit draw');
 if(p.rows.length>2048||p.rows.some((r,i)=>!Number.isInteger(r.id)||Math.abs(r.id)>=524288||!valid(r.shares)||r.shares===0n||i>0&&r.id<=p.rows[i-1].id))throw Error('Sorted nonzero withdrawal rows required (at most 2048)');
 if(!p.rows.length&&creditBase===0n&&creditQuote===0n)throw Error('Withdrawal needs rows or a principal credit draw');
 const position=positionAddress(p.market,p.owner,p.positionId),pages=p.pages.map(pubkey=>({pubkey,isSigner:false,isWritable:true}));
 const ix=buildMagpiInstruction('remove_liquidity',{
  owner:p.owner,pool:p.market,position,
  base_vault:p.base.vault,quote_vault:p.quote.vault,user_base_token_account:p.base.recipient,user_quote_token_account:p.quote.recipient,
  base_token_program:p.base.program,quote_token_program:p.quote.program,
 },{removal_bins:encodeRemovalBins(p.rows),principal_credit_base:creditBase,principal_credit_quote:creditQuote,min_base_amount:p.minimumNetBase,min_quote_amount:p.minimumNetQuote},[...(p.tokenContext??[]),...pages]);
 return {instructions:[ix],atomicRequired:true};
}

/** Permissionless position setup with an explicit row count; page setup remains
 * an explicit reusable pool operation. Creation is bounded by the 10,240-byte
 * CPI allocation: at most 108 rows (216 + 92 x 108 bytes). For more rows use
 * planExactPositionStorage, which appends resize growth in the same transaction. */
export function initializePosition(p:{owner:PublicKey;market:PublicKey;positionId:bigint;capacity:number;payer?:PublicKey}):TransactionInstruction {
 if(!Number.isInteger(p.capacity)||p.capacity<1||p.capacity>108)throw Error('Initial position capacity must be 1..108; grow larger positions in the same transaction (planExactPositionStorage)');
 return buildMagpiInstruction('initialize_position',{owner:p.owner,payer:p.payer??p.owner,pool:p.market,position:positionAddress(p.market,p.owner,p.positionId),system_program:SystemProgram.programId},{position_id:p.positionId,bin_capacity:p.capacity});
}

/** Direct weighted funding. The caller chooses the target bins and one weight
 * each; native execution decides each bin's asset from the live active bin,
 * allocates each asset over its side by weight (the active bin counts once,
 * its weight split by its live value mix), applies the active bin's own ratio
 * (spilling its excess to the same side), authenticates ownership,
 * settles old fees and calculates accepted shares. Only placed atoms leave the
 * wallet. maximumBase/maximumQuote are wallet-gross atoms; the bin slippage
 * tolerance is a bin count, never basis points. */
export function addLiquidity(p:LpPositionContext & {
 binPlacement?:BinPlacement;binStepBps?:number;
 targets:TargetBin[];
 expectedActiveBinId:number;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint;
}):TransactionInstruction {
 rejectLegacyLiquidityParameters(p);
 const required=placementPageIds({...p,targetBinIds:p.targets.map(r=>r.id)});
 if(required.some(id=>!p.pages.some(k=>k.equals(pageAddress(p.market,id)))))throw Error('Incomplete destination page envelope');
 if(new Set(p.pages.map(k=>k.toBase58())).size!==p.pages.length)throw Error('Duplicate destination page');
 return buildMagpiInstruction('add_liquidity',{
  owner:p.owner,pool:p.market,position:positionAddress(p.market,p.owner,p.positionId),
  base_vault:p.base.vault,quote_vault:p.quote.vault,user_base_token_account:p.base.recipient,user_quote_token_account:p.quote.recipient,
  base_token_program:p.base.program,quote_token_program:p.quote.program,
 },{args:{bin_placement:placementMode(p.binPlacement),expected_active_bin_id:p.expectedActiveBinId,max_active_bin_slippage:p.maxActiveBinSlippage,max_base_amount:p.maximumBase,max_quote_amount:p.maximumQuote,
 target_bins:encodeTargetBins(p.targets)}},[...(p.tokenContext??[]),...p.pages.map(pubkey=>({pubkey,isSigner:false,isWritable:true}))]);
}

/** Token percentages are an SDK planning detail that becomes one weight per
 * bin. Bins above the expected active bin carry base bps, bins below it quote
 * bps; the active bin may carry both, with equal bps, since one weight serves
 * both sides. Each funded asset's bps sum to 10000. On chain the active bin
 * counts once: its weight splits between the assets by its live value mix
 * (share f quote), so it takes about (1 - f) of its base bps and f of its quote
 * bps, one bin's worth in its own ratio, and each side's other bins scale up
 * proportionally. For exact atom amounts use `targetWeightsFromAmounts`.
 * No automatic swap; the live active bin decides sides at execution
 * (FollowActiveBin keeps the shape relative to it). */
export type DepositDistribution={id:number;baseBps:number;quoteBps:number};
export function planDepositDistribution(p:{rows:DepositDistribution[];expectedActiveBinId:number;maximumBase:bigint;maximumQuote:bigint}):TargetBin[] {
 const u64=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
 if(!u64(p.maximumBase)||!u64(p.maximumQuote)||!p.rows.length||p.rows.length>2048||!Number.isInteger(p.expectedActiveBinId))throw Error('Invalid deposit budgets or bin count');
 let baseBps=0,quoteBps=0;
 const active=p.expectedActiveBinId,base=p.maximumBase!==0n,quote=p.maximumQuote!==0n;
 const targets=p.rows.map((r,i)=>{
  if(!Number.isInteger(r.id)||Math.abs(r.id)>=524288||i>0&&r.id<=p.rows[i-1].id
   ||![r.baseBps,r.quoteBps].every(n=>Number.isInteger(n)&&n>=0&&n<=10000))throw Error('Invalid sorted deposit distribution');
  if('minShares' in r)throw Error('Retired parameter minShares; per-bin share minima are gone');
  if((r.id>active&&r.quoteBps!==0)||(r.id<active&&r.baseBps!==0))throw Error('Deposit percentage on the wrong side of the expected active bin');
  baseBps+=r.baseBps;quoteBps+=r.quoteBps;
  let weight:number;
  if(r.id===active){
   if(base&&quote){if(r.baseBps!==r.quoteBps)throw Error('The active bin takes the same share of each asset');weight=r.baseBps;}
   else weight=base?r.baseBps:r.quoteBps;
  }else weight=r.id>active?r.baseBps:r.quoteBps;
  return {id:r.id,weight};
 }).filter(t=>t.weight!==0);
 if((base?baseBps!==10000:baseBps!==0)||(quote?quoteBps!==10000:quoteBps!==0)||!targets.length||targets.some(t=>t.weight>MAX_WEIGHT))throw Error('Deposit percentages must sum to 10000 for each funded asset');
 return targets;
}
export function addLiquidityByDistribution(p:Omit<Parameters<typeof addLiquidity>[0],'targets'> & {rows:DepositDistribution[]}) {
 rejectLegacyLiquidityParameters(p);
 const {rows,...rest}=p;
 return addLiquidity({...rest,targets:planDepositDistribution(p)});
}
/** Advisory snapshot preview. Native execution authenticates the same explicit
 * token maxima and applies live sides, ratio, drift and share checks. Pass the
 * owner's `position` account for an existing position so sub-floor top-ups of a
 * qualifying entry preview as native places them.
 * Absolute destinations stay fixed. FollowActiveBin translates destinations by
 * the live cursor drift within the signed tolerance. Ineligible plans reject atomically. */
export function prepareAddLiquidity(p:Omit<Parameters<typeof addLiquidity>[0],'targets'> & ({rows:DepositDistribution[]}|{targets:TargetBin[]}) & {snapshot:SnapshotContext;position?:MarketAccount}) {
 rejectLegacyLiquidityParameters(p);
 if(!p.snapshot.market.key.equals(p.market)
  ||!p.snapshot.baseVault.key.equals(p.base.vault)||!p.snapshot.quoteVault.key.equals(p.quote.vault)
  ||p.pages.length!==p.snapshot.pages.length||p.pages.some((key,i)=>!key.equals(p.snapshot.pages[i].key)))throw Error('deposit snapshot does not match accounts');
 const targets='targets' in p?p.targets:planDepositDistribution(p);
 // The owner's existing position makes the per-entry floor exact for top-ups; without it every entry reads as new.
 const preview=previewFunding(p.snapshot,{...p,targets,position:p.position?{owner:p.owner,positionId:p.positionId,account:p.position}:undefined});
 const {rows:_rows,position:_position,...rest}=p as typeof p & {rows?:DepositDistribution[]};
 return {instruction:addLiquidity({...rest,targets}),plan:{...p,targets,preview}};
}

/** Rebuild a follow-mode request against a new observation, preserving every
 * budget and weight. Derives required page addresses, but does not allocate
 * capacity or reserve state; use planPlacementPages and simulate before signing. */
export function refreshAddLiquidityRequest(p:Parameters<typeof addLiquidity>[0],observedActiveBinId:number){
 if(p.binStepBps===undefined)throw Error('Refresh requires binStepBps');
 const plan=refreshDestinationPlan({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,rows:p.targets},observedActiveBinId,p.binStepBps);
 const pageIds=placementPageIds({...p,expectedActiveBinId:plan.expectedActiveBinId,targetBinIds:plan.rows.map(r=>r.id)});
 return {...p,expectedActiveBinId:plan.expectedActiveBinId,targets:plan.rows,pages:pageIds.map(id=>pageAddress(p.market,id))};
}
