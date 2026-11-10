// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {rejectLegacyLiquidityParameters,rejectLegacyParameterNames} from './instruction-params.js';
/** Atomic cursor synchronization: moving up may cross bids, moving down asks; any
 * other share-bearing bin on the path rejects. No oracle or silent fallback. */
import {PublicKey,TransactionInstruction} from '@solana/web3.js';
import {buildMagpiInstruction,pageAddress,priceQ64,decodeInstruction,MAGPI_IDL} from './market.js';
import {idFromUnitPrice,type ExactRatio,type PriceUnits} from './strategy.js';
const uint=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
export function syncActiveBinInstruction(p:{market:PublicKey;step:number;target:number;expectedActiveBinId:number;pages:number[]}) {
 rejectLegacyLiquidityParameters(p);
 rejectLegacyParameterNames(p,['expirySlot','expiry_slot']);
 priceQ64(p.target,p.step);priceQ64(p.expectedActiveBinId,p.step);
 if(p.pages.some((id,i)=>!Number.isInteger(id)||id< -2048||id>2047||(i>0&&id<=p.pages[i-1])))throw Error('Invalid synchronization envelope');
 return buildMagpiInstruction('sync_active_bin',{pool:p.market,},
  {target_active_bin_id:p.target,expected_active_bin_id:p.expectedActiveBinId},
  p.pages.map(id=>({pubkey:pageAddress(p.market,id),isWritable:false,isSigner:false})));
}
/** Build one atomic transaction's instructions: optional withdrawal, sync, then
 * exact-target funding. Caller must supply every post-withdrawal indexed page of
 * the path. Native execution proves the path crossable; an unavailable target aborts all.
 * Market price is canonical quote/base human units (or explicitly reversed).
 * Observation freshness is caller policy; no instruction-level deadline is imposed.
 * This does not reprice fixed bins or certify the external price provider. */
export function synchronizedFundingInstructions(p:{market:PublicKey;step:number;expectedActiveBinId:number;
 marketPrice:ExactRatio;units:PriceUnits;observedSlot:bigint;currentSlot:bigint;maximumAgeSlots:bigint;
 pages:number[];withdrawals?:TransactionInstruction[];funding:TransactionInstruction[]}) {
 rejectLegacyLiquidityParameters(p);
 rejectLegacyParameterNames(p,['expirySlot','expiry_slot']);
 if(![p.observedSlot,p.currentSlot,p.maximumAgeSlots].every(uint)||p.currentSlot<p.observedSlot
   ||p.currentSlot-p.observedSlot>p.maximumAgeSlots||!uint(p.observedSlot+p.maximumAgeSlots))throw Error('Stale market price');
 // Use the canonical price ceiling, including reversed display pairs.
 const target=idFromUnitPrice(p.marketPrice,p.step,p.units,p.units.reversed?'floor':'ceil');
 if(!p.funding.length)throw Error('Funding required');
 const program=new PublicKey(MAGPI_IDL.address);
 for(const instruction of p.funding){
  const decoded=decodeInstruction(instruction.data),args=decoded.args.args as Record<string,unknown>;
  if(!instruction.programId.equals(program)||decoded.name!=='add_liquidity'
    ||!instruction.keys[1]?.pubkey.equals(p.market)
    ||args.expected_active_bin_id!==BigInt(target)||args.max_active_bin_slippage!==0n)throw Error('Funding must use the exact market-price target');
 }
 // Permit only native withdrawals from this market before the guard; never a
 // caller-supplied intervening swap or a transaction-splitting fallback.
 for(const instruction of p.withdrawals??[]){
  if(!instruction.programId.equals(program)||decodeInstruction(instruction.data).name!=='remove_liquidity'
    ||!instruction.keys[1]?.pubkey.equals(p.market))throw Error('Invalid synchronized withdrawal');
 }
 return {target,instructions:[...(p.withdrawals??[]),syncActiveBinInstruction({...p,target}),...p.funding],requiresAtomicTransaction:true as const};
}
