// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Invert the native cumulative transfer-tax budget rule without decoding mint
 * extensions independently or charging a transfer fee once per position bin. */
import {previewTransfer,type SnapshotContext} from './market.js';
export function planNetFundingBudgets(
 snapshot:SnapshotContext,
 rows:readonly {netBase:bigint;netQuote:bigint}[],
 limits:{maximumGrossBase:bigint;maximumGrossQuote:bigint},
){
 const valid=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
 if(!rows.length||rows.length>64||![limits.maximumGrossBase,limits.maximumGrossQuote,...rows.flatMap(r=>[r.netBase,r.netQuote])].every(valid))throw Error('Invalid net funding budget');
 const caps=[limits.maximumGrossBase,limits.maximumGrossQuote];
 const caches=[new Map<bigint,bigint>(),new Map<bigint,bigint>()];
 const net=(side:number,gross:bigint)=>{
  const cached=caches[side].get(gross);if(cached!==undefined)return cached;
  const receipt=previewTransfer(snapshot,side===0?gross:0n,side===1?gross:0n);
  const value=side===0?receipt.netBase:receipt.netQuote;caches[side].set(gross,value);return value;
 };
 const gross=(side:number,wanted:bigint)=>{
  if(wanted>caps[side]||net(side,caps[side])<wanted)throw Error('Net funding exceeds gross wallet cap');
  if(net(side,wanted)===wanted)return wanted;
  let lo=wanted,hi=caps[side];
  while(lo<hi){const mid=(lo+hi)>>1n;if(net(side,mid)<wanted)lo=mid+1n;else hi=mid;}
  if(net(side,lo)!==wanted)throw Error('Net funding amount is not representable');
  return lo;
 };
 const wanted=[0n,0n],prior=[0n,0n];
 const budgets=rows.map(row=>{
  const next=[row.netBase,row.netQuote].map((amount,side)=>{
   wanted[side]+=amount;
   const cumulative=gross(side,wanted[side]),delta=cumulative-prior[side];
   if(delta<0n||net(side,cumulative)-net(side,prior[side])!==amount)throw Error('Invalid cumulative funding allocation');
   prior[side]=cumulative;return delta;
  });
  return {...row,grossBase:next[0],grossQuote:next[1]};
 });
 return {rows:budgets,grossBase:prior[0],grossQuote:prior[1],netBase:wanted[0],netQuote:wanted[1],withheldBase:prior[0]-wanted[0],withheldQuote:prior[1]-wanted[1],scope:'maximum_budget_conversion_not_execution_receipt' as const,rounding:'single_transfer_cumulative_differences' as const,requiresFreshState:true as const};
}
