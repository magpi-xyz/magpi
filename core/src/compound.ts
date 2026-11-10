// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {refreshDestinationPlan,placementMode,placementPageIds,type BinPlacement} from './bin-placement.js';
import {rejectLegacyLiquidityParameters} from './instruction-params.js';
/** Fee-only internal funding: no principal burn, wallet transfer or automatic swap. */
import {PublicKey} from '@solana/web3.js';
import {positionAddress,pageAddress,buildMagpiInstruction,encodeBinIds,encodeTargetBins,type TargetBin} from './market.js';

export type CompoundFeesRequest={
 binPlacement?:BinPlacement;binStepBps?:number;
 owner:PublicKey;pool:PublicKey;positionId:bigint;
 /** Empty selects retained position credit only. Selected fees are added to that credit. */
 sourceBinIds:number[];
 /** One weight per target bin; the live active bin decides each bin's asset.
  * Credit no target can take stays fee credit (claimable). */
 targets:TargetBin[];
 expectedActiveBinId:number;maxActiveBinSlippage:number;
 minBaseCompounded:bigint;minQuoteCompounded:bigint;
};
/** Reuses the compact source-ID and target-bin codecs. No mint/hook/anchor
 * context is needed: all tokens remain in vaults. Signed minima apply to actual
 * fee atoms added to principal. This is an instruction builder, not a preview:
 * simulate against fresh state. Deposits must be enabled and all ordinary
 * target eligibility rules still apply. */
export function compoundFees(p:CompoundFeesRequest){
 rejectLegacyLiquidityParameters(p);
 const u64=(n:unknown)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
 const bin=(n:number)=>Number.isInteger(n)&&n>=-524287&&n<=524287;
 if(![p.positionId,p.minBaseCompounded,p.minQuoteCompounded].every(u64)||!bin(p.expectedActiveBinId)
  ||!Number.isInteger(p.maxActiveBinSlippage)||p.maxActiveBinSlippage<0||p.maxActiveBinSlippage>0xffff_ffff
  ||p.sourceBinIds.some(n=>!bin(n))||!p.targets.length||p.targets.length>2048)throw Error('Invalid compound limits');
 if(p.targets.some((r,i)=>!bin(r.id)||(i>0&&r.id<=p.targets[i-1].id)))throw Error('Invalid compound targets');
 const source_bin_ids=encodeBinIds(p.sourceBinIds);
 const pages=placementPageIds({...p,targetBinIds:p.targets.map(r=>r.id)});
 return buildMagpiInstruction('compound_fees',{
  owner:p.owner,pool:p.pool,position:positionAddress(p.pool,p.owner,p.positionId),
 },{args:{bin_placement:placementMode(p.binPlacement),expected_active_bin_id:p.expectedActiveBinId,max_active_bin_slippage:p.maxActiveBinSlippage,
  source_bin_ids,target_bins:encodeTargetBins(p.targets),min_base_compounded:p.minBaseCompounded,min_quote_compounded:p.minQuoteCompounded}},
 pages.map(id=>({pubkey:pageAddress(p.pool,id),isSigner:false,isWritable:true})));
}

/** Inclusive fee-source range, encoded as a compact stride rather than per-bin
 * IDs. Target weights remain explicit and independent of this range. */
export function compoundFeesByRange(p:Omit<CompoundFeesRequest,'sourceBinIds'> & {sourceBinRange:{lowerBinId:number;upperBinId:number}}){
 const {lowerBinId,upperBinId}=p.sourceBinRange;
 const count=upperBinId-lowerBinId+1;
 if(!Number.isInteger(lowerBinId)||!Number.isInteger(upperBinId)||count<1||count>2048)throw Error('Invalid compound source range');
 return compoundFees({...p,sourceBinIds:Array.from({length:count},(_,i)=>lowerBinId+i)});
}

/** Refresh only destinations/reference; fee source IDs and all minima stay fixed. */
export function refreshCompoundFeesRequest(p:CompoundFeesRequest,observedActiveBinId:number):CompoundFeesRequest{
 if(p.binStepBps===undefined)throw Error('Refresh requires binStepBps');
 const plan=refreshDestinationPlan({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,rows:p.targets},observedActiveBinId,p.binStepBps);
 return {...p,expectedActiveBinId:plan.expectedActiveBinId,targets:plan.rows};
}
