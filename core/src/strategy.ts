// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {rejectLegacyLiquidityParameters} from './instruction-params.js';
/** Pure absolute-price strategy planning. No signing, RPC or automatic splitting. */
import { PublicKey } from '@solana/web3.js';
import { priceQ64, positionAddress, buildMagpiInstruction, shapeTargetWeights, shapeWeightsFromSideAmounts, encodeTargetBins, type SnapshotContext, type TargetBin } from './market.js';
import {rejectLegacyParameterNames} from './instruction-params.js';

export type PriceUnits = {baseDecimals:number;quoteDecimals:number;reversed?:boolean};
export type ExactRatio = {numerator:bigint;denominator:bigint};
const Q=1n<<64n, U64=(1n<<64n)-1n;
function units(u:PriceUnits) {
  if(![u.baseDecimals,u.quoteDecimals].every(n=>Number.isInteger(n)&&n>=0&&n<=255)
    ||u.reversed!==undefined&&typeof u.reversed!=='boolean')throw Error('invalid absolute price units');
}
function ratio(r:ExactRatio) {
  if(typeof r.numerator!=='bigint'||typeof r.denominator!=='bigint'||r.numerator<=0n||r.denominator<=0n
    ||r.numerator.toString(2).length>4096||r.denominator.toString(2).length>4096)throw Error('invalid exact price ratio');
}
/** Human quote units per base unit, or its exact reciprocal for reversed UI. */
export function unitPrice(id:number,step:number,u:PriceUnits):ExactRatio {
  units(u);const numerator=priceQ64(id,step)*10n**BigInt(u.baseDecimals),denominator=Q*10n**BigInt(u.quoteDecimals);
  return u.reversed?{numerator:denominator,denominator:numerator}:{numerator,denominator};
}
export function representableIds(step:number) {
  priceQ64(0,step);
  const bound=(sign:number)=>{let low=0,high=524288;while(high-low>1){const mid=Math.floor((low+high)/2);try{priceQ64(sign*mid,step);low=mid;}catch{high=mid;}}return sign*low;};
  return {lower:bound(-1),upper:bound(1)};
}
/** Floor/ceil are in displayed price units, including reversed pairs. No floats,
 * logarithms, Q64 target truncation, or silent domain clamping. */
export function idFromUnitPrice(r:ExactRatio,step:number,u:PriceUnits,rounding:'floor'|'ceil'):number {
  ratio(r);units(u);if(rounding!=='floor'&&rounding!=='ceil')throw Error('invalid price rounding');
  const canonical=u.reversed?{numerator:r.denominator,denominator:r.numerator}:r;
  const n=canonical.numerator*10n**BigInt(u.quoteDecimals)*Q,d=canonical.denominator*10n**BigInt(u.baseDecimals);
  const {lower,upper}=representableIds(step),compare=(id:number)=>priceQ64(id,step)*d-n;
  if(compare(lower)>0n||compare(upper)<0n)throw Error('price outside representable absolute grid');
  let low=lower,high=upper;
  while(low<high){const mid=Math.ceil((low+high)/2);if(compare(mid)<=0n)low=mid;else high=mid-1;}
  const physicalCeil=rounding==='ceil'!==!!u.reversed;
  return physicalCeil&&compare(low)!==0n?low+1:low;
}
/** Translate once from a chosen entry price. Future cursor/reference movement
 * cannot change these IDs. Endpoints round inward to the requested UI range. */
export function entryPreset(entry:ExactRatio,lowerMultiplier:ExactRatio,upperMultiplier:ExactRatio,step:number,u:PriceUnits) {
  for(const r of [entry,lowerMultiplier,upperMultiplier])ratio(r);
  if(lowerMultiplier.numerator*upperMultiplier.denominator>upperMultiplier.numerator*lowerMultiplier.denominator)throw Error('inverted preset range');
  const lowerPrice={numerator:entry.numerator*lowerMultiplier.numerator,denominator:entry.denominator*lowerMultiplier.denominator};
  const upperPrice={numerator:entry.numerator*upperMultiplier.numerator,denominator:entry.denominator*upperMultiplier.denominator};
  const lowerDisplayId=idFromUnitPrice(lowerPrice,step,u,'ceil'),upperDisplayId=idFromUnitPrice(upperPrice,step,u,'floor');
  const lower=u.reversed?upperDisplayId:lowerDisplayId,upper=u.reversed?lowerDisplayId:upperDisplayId;
  if(lower>upper)throw Error('preset contains no absolute grid price');
  return {lower,upper,lowerDisplayId,upperDisplayId,lowerPrice,upperPrice};
}

/** A chosen entry-relative limit becomes one fixed native price. Bids round
 * down and asks up in the displayed pair, so quantization never worsens the
 * authorized limit. Always display actualPrice alongside requestedPrice. */
export function entryLimit(entry:ExactRatio,multiplier:ExactRatio,side:'bid'|'ask',step:number,u:PriceUnits) {
  ratio(entry);ratio(multiplier);if(side!=='bid'&&side!=='ask')throw Error('invalid market limit side');
  const requestedPrice={numerator:entry.numerator*multiplier.numerator,denominator:entry.denominator*multiplier.denominator};
  const id=idFromUnitPrice(requestedPrice,step,u,side==='bid'?'floor':'ceil');
  return {id,side,requestedPrice,actualPrice:unitPrice(id,step,u)};
}

export type QuantityShape='spot'|'curve'|'bidAsk'|'hybrid';
const SHAPES:Record<QuantityShape,0|1|2|3>={spot:0,curve:1,bidAsk:2,hybrid:3};
/** One weight per target bin, pinned to the expected active bin. Amounts are
 * allocated at execution: each asset over its side of the live active bin in
 * proportion to weight. The plan carries no per-bin amounts or segments. */
export type QuantityPlan={expectedActiveBinId:number;targets:TargetBin[];maximumBase:bigint;maximumQuote:bigint};
export type StrategyParameters=Parameters<typeof planQuantityStrategy>[0];
type Layer={shape:QuantityShape;baseWeightPpm:number;quoteWeightPpm:number};
const RETIRED_STRATEGY=['segmentRows','segmentBins','minimumShares','minimumFirstFundingAtoms','rows','segments'];
function strategyInputs(p:{ids:number[];step:number;expectedActiveBinId:number;maximumBase:bigint;maximumQuote:bigint;includeActive?:boolean;valueFlat?:boolean}) {
  rejectLegacyLiquidityParameters(p);rejectLegacyParameterNames(p,RETIRED_STRATEGY);
  if(p.ids.length<1||p.ids.length>2048
    ||![p.maximumBase,p.maximumQuote].every(n=>typeof n==='bigint'&&n>=0n&&n<=U64)
    ||p.maximumBase+p.maximumQuote===0n
    ||p.includeActive!==undefined&&typeof p.includeActive!=='boolean'||p.valueFlat!==undefined&&typeof p.valueFlat!=='boolean')throw Error('invalid market strategy');
  priceQ64(p.expectedActiveBinId,p.step);
  p.ids.forEach((id,i)=>{priceQ64(id,p.step);if(i&&p.ids[i-1]>=id)throw Error('unsorted or duplicate market strategy IDs');});
}
/** Per-side virtual amounts of a layer mix: each layer's shape weights over
 * the side's eligible bins (ranked from the active bin), normalized by the
 * layer's total and mixed by the layer's PPM share. Exact rationals over one
 * common denominator; value-flat divides base-side amounts by bin price. */
function layeredAmounts(p:{ids:number[];step:number;expectedActiveBinId:number;maximumBase:bigint;maximumQuote:bigint;includeActive?:boolean;valueFlat?:boolean},layers:Layer[]) {
  const active=p.expectedActiveBinId,amounts=new Map<number,{base:bigint;quote:bigint}>();
  for(const base of [true,false]){
    if((base?p.maximumBase:p.maximumQuote)===0n)continue;
    const eligible=p.ids.filter(id=>(base?id>active:id<active)||(p.includeActive&&id===active));
    if(!eligible.length)throw Error('no eligible market strategy side');
    const funded=layers.filter(l=>(base?l.baseWeightPpm:l.quoteWeightPpm)>0);
    const weights=funded.map(l=>shapeTargetWeights(SHAPES[l.shape],eligible,active).map(t=>BigInt(t.weight)));
    const sums=weights.map(w=>w.reduce((a,b)=>a+b,0n));
    eligible.forEach((id,i)=>{
      let n=0n;funded.forEach((l,k)=>{n+=BigInt(base?l.baseWeightPpm:l.quoteWeightPpm)*weights[k][i]*sums.reduce((a,b,m)=>m===k?a:a*b,1n);});
      if(p.valueFlat&&base)n=n*priceQ64(active,p.step)*(1n<<32n)/priceQ64(id,p.step);
      const row=amounts.get(id)??{base:0n,quote:0n};if(base)row.base=n;else row.quote=n;amounts.set(id,row);
    });
  }
  return [...amounts].map(([id,a])=>({id,...a})).sort((x,y)=>x.id-y.id);
}
/** Rank the eligible bins of each funded side from the expected active bin under
 * `shape` and emit one weight per bin. The active bin is opt-in and then holds
 * one bin's worth of its rank, split between the assets by its live value mix
 * on chain. `valueFlat` pre-scales base-side weights
 * by price so a spot shape is flat in quote value; `u16` precision bounds how
 * wide a value-flat range can be expressed exactly. Preview before signing. */
export function planQuantityStrategy(p:{ids:number[];step:number;expectedActiveBinId:number;maximumBase:bigint;maximumQuote:bigint;shape:QuantityShape;includeActive?:boolean;valueFlat?:boolean}):QuantityPlan {
  strategyInputs(p);
  if(!Object.hasOwn(SHAPES,p.shape))throw Error('invalid market strategy');
  const active=p.expectedActiveBinId;
  const eligible=p.ids.filter(id=>(p.maximumBase>0n&&id>active)||(p.maximumQuote>0n&&id<active)||(p.includeActive&&id===active));
  if(!eligible.length||p.maximumBase>0n&&!eligible.some(id=>id>=active)||p.maximumQuote>0n&&!eligible.some(id=>id<=active))throw Error('no eligible market strategy side');
  // Plain shapes are exact u16 ranks; value-flat mixes prices in and is fitted.
  const targets=p.valueFlat
    ?shapeWeightsFromSideAmounts(layeredAmounts(p,[{shape:p.shape,baseWeightPpm:1_000_000,quoteWeightPpm:1_000_000}]),active)
    :shapeTargetWeights(SHAPES[p.shape],eligible,active);
  return {expectedActiveBinId:p.expectedActiveBinId,targets,maximumBase:p.maximumBase,maximumQuote:p.maximumQuote};
}

/** Up to three independent shape layers per asset. Each funded asset's layer shares sum
 * to one million; each layer ranks its shape over the FULL eligible side and
 * the mix becomes one weight per bin. Integer remainders are settled on chain. */
export function planLayeredStrategy(p:Omit<StrategyParameters,'shape'>&{layers:Layer[]}):QuantityPlan {
  strategyInputs(p);
  if(p.layers.length<1||p.layers.length>6||p.layers.some(l=>!Object.hasOwn(SHAPES,l.shape)||![l.baseWeightPpm,l.quoteWeightPpm].every(n=>Number.isInteger(n)&&n>=0&&n<=1_000_000)))throw Error('invalid market strategy layers');
  for(const [side,budget] of [['base',p.maximumBase],['quote',p.maximumQuote]] as const){
    const sum=p.layers.reduce((n,l)=>n+(side==='base'?l.baseWeightPpm:l.quoteWeightPpm),0);
    if(budget>0n?sum!==1_000_000:sum!==0&&sum!==1_000_000)throw Error('market layer weights must normalize each funded asset');
  }
  const targets=shapeWeightsFromSideAmounts(layeredAmounts(p,p.layers),p.expectedActiveBinId);
  if(!targets.length)throw Error('market layered strategy has no funded bins');
  return {expectedActiveBinId:p.expectedActiveBinId,targets,maximumBase:p.maximumBase,maximumQuote:p.maximumQuote};
}
/** One deposit instruction carrying the plan's weights and budgets. The caller
 * must preflight the COMPLETE envelope; this API never sends transactions.
 * Funding allocates by weight at execution and never converts assets; what the
 * active bin's ratio cannot take spills to its side, and anything no target
 * can take stays in the wallet. Position/page capacity and on-chain maker
 * admission still apply. */
export function quantityFundingInstructions(r:SnapshotContext,owner:PublicKey,userBase:PublicKey,userQuote:PublicKey,positionId:bigint,plan:QuantityPlan,maxActiveBinSlippage:number) {
 rejectLegacyLiquidityParameters(plan);rejectLegacyParameterNames(plan,['rows','segments']);
  if(!plan.targets.length||plan.targets.length>2048||![plan.maximumBase,plan.maximumQuote].every(n=>typeof n==='bigint'&&n>=0n&&n<=U64))throw Error('modified market quantity plan');
  return [buildMagpiInstruction('add_liquidity',{
    owner,pool:r.market.key,position:positionAddress(r.market.key,owner,positionId),
    base_vault:r.baseVault.key,quote_vault:r.quoteVault.key,user_base_token_account:userBase,user_quote_token_account:userQuote,
    base_token_program:r.baseVault.owner,quote_token_program:r.quoteVault.owner,
  },{args:{expected_active_bin_id:plan.expectedActiveBinId,max_active_bin_slippage:maxActiveBinSlippage,
    max_base_amount:plan.maximumBase,max_quote_amount:plan.maximumQuote,target_bins:encodeTargetBins(plan.targets)}},[
    ...(r.tokenMints??[]).map(a=>({pubkey:a.key,isSigner:false,isWritable:false})),
    ...r.pages.map(a=>({pubkey:a.key,isSigner:false,isWritable:true})),
  ])];
}
