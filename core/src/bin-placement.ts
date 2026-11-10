// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Destination placement only: source bin IDs never move. No signing or sending. */
import {priceQ64} from './market.js';
export type BinPlacement='Absolute'|'FollowActiveBin';
export type DestinationPlan<R extends {id:number}>={binPlacement:BinPlacement;expectedActiveBinId:number;maxActiveBinSlippage:number;rows:R[]};
const id=(n:number)=>{if(!Number.isSafeInteger(n)||Math.abs(n)>=524288)throw Error('Bin outside supported grid');return n;};
export function placementMode(mode:BinPlacement|undefined):BinPlacement{if(mode===undefined)return 'Absolute';if(mode!=='Absolute'&&mode!=='FollowActiveBin')throw Error('Invalid bin placement');return mode;}
function rowsValid(rows:{id:number}[]){if(!rows.length||rows.length>2048||rows.some((r,i)=>id(r.id)!==r.id||i>0&&r.id<=rows[i-1].id))throw Error('Sorted unique destination rows required');}
function guard(expected:number,drift:number){id(expected);if(!Number.isInteger(drift)||drift<0||drift>0xffffffff)throw Error('Invalid active-bin slippage');}
/** Resolve a snapshot preview without modifying the signed plan or its minima. */
export function resolveDestinationBins<R extends {id:number}>(p:DestinationPlan<R>,live:number,step:number):R[]{
 guard(p.expectedActiveBinId,p.maxActiveBinSlippage);rowsValid(p.rows);id(live);
 if(Math.abs(live-p.expectedActiveBinId)>p.maxActiveBinSlippage)throw Error('Active bin exceeds caller slippage');
 const shift=placementMode(p.binPlacement)==='FollowActiveBin'?live-p.expectedActiveBinId:0;
 return p.rows.map(r=>{priceQ64(r.id,step);const target=id(r.id+shift);priceQ64(target,step);return {...r,id:target};});
}
/** FollowActiveBin only: a refresh changes both the reference and submitted
 * destinations together so the signed offsets survive. All amounts, weights and
 * minimum shares remain byte-for-byte equivalent integer values. Absolute plans
 * throw: re-plan against the observed active bin rather than moving the reference. */
export function refreshDestinationPlan<R extends {id:number}>(p:DestinationPlan<R>,observedActiveBinId:number,step:number):DestinationPlan<R>{
 guard(p.expectedActiveBinId,p.maxActiveBinSlippage);rowsValid(p.rows);id(observedActiveBinId);priceQ64(observedActiveBinId,step);
 // An Absolute plan has no cursor-relative intent: moving its slippage reference while
 // keeping the bins would silently re-centre the signed drift bound.
 if(placementMode(p.binPlacement)!=='FollowActiveBin')throw Error('Absolute plans cannot be refreshed: build a new plan against the observed active bin instead of moving the slippage reference');
 const shift=observedActiveBinId-p.expectedActiveBinId;
 const rows=p.rows.map(r=>{priceQ64(r.id,step);const target=id(r.id+shift);priceQ64(target,step);return {...r,id:target};});
 return {...p,expectedActiveBinId:observedActiveBinId,rows};
}
export type PlacementPageState={pageIndex:number;capacity:number;binIds:number[]};
/** Preparation only. Page records can change before execution: re-read, prepare
 * rent/storage, then simulate the entire signed transaction. This is not a reservation.
 * Capacities include ALL existing records, including empty records, and the
 * maximum simultaneous new destination records under any permitted integer drift.
 * Sources must already exist and are included without translation. Freed slots
 * in a fresh snapshot are reusable. This conservative preparation does not
 * subtract source bins: exiting one position need not empty a shared bin. */
export function planPlacementPages(p:{binPlacement?:BinPlacement;expectedActiveBinId:number;maxActiveBinSlippage:number;binStepBps:number;targetBinIds:number[];sourceBinIds?:number[];pageStates:PlacementPageState[]}){
 guard(p.expectedActiveBinId,p.maxActiveBinSlippage);
 if(!p.targetBinIds.length||p.targetBinIds.length>2048||p.targetBinIds.some((n,i)=>id(n)!==n||i>0&&n<=p.targetBinIds[i-1]))throw Error('Sorted unique destination rows required');
 const d=placementMode(p.binPlacement)==='FollowActiveBin'?p.maxActiveBinSlippage:0;
 const pages=new Set<number>(),states=new Map<number,PlacementPageState>();
 for(const s of p.pageStates){
  if(!Number.isInteger(s.pageIndex)||s.pageIndex< -2048||s.pageIndex>2047||!Number.isInteger(s.capacity)||s.capacity<0||s.capacity>256||s.binIds.length>s.capacity||new Set(s.binIds).size!==s.binIds.length||states.has(s.pageIndex)||s.binIds.some(n=>Math.floor(id(n)/256)!==s.pageIndex))throw Error('Invalid page capacity snapshot');
  states.set(s.pageIndex,s);
 }
 for(const target of p.targetBinIds){
  const lo=id(target-d),hi=id(target+d);priceQ64(lo,p.binStepBps);priceQ64(hi,p.binStepBps);
  for(let page=Math.floor(lo/256);page<=Math.floor(hi/256);page++)pages.add(page);
 }
 for(const source of p.sourceBinIds??[]){const page=Math.floor(id(source)/256);if(!states.get(page)?.binIds.includes(source))throw Error('Missing source bin in page snapshot');pages.add(page);}
 if(pages.size>255)throw Error('Destination envelope exceeds native 255-page context; prepare a smaller signed plan');
 return [...pages].sort((a,b)=>a-b).map(pageIndex=>{
  const state=states.get(pageIndex),existing=state?.binIds??[],events=new Map<number,number>();
  const event=(at:number,delta:number)=>events.set(at,(events.get(at)??0)+delta);
  for(const target of p.targetBinIds){
   const low=Math.max(-d,pageIndex*256-target),high=Math.min(d,pageIndex*256+255-target);
   if(low>high)continue;
   event(low,1);event(high+1,-1);
   for(const occupied of existing){const shift=occupied-target;if(shift>=low&&shift<=high){event(shift,-1);event(shift+1,1);}}
  }
  let added=0,maxAdded=0;for(const [,delta] of [...events].sort(([a],[b])=>a-b)){added+=delta;maxAdded=Math.max(maxAdded,added);}
  const requiredCapacity=existing.length+maxAdded;
  return {pageIndex,currentCapacity:state?.capacity??0,requiredCapacity,needsInitialization:!state,needsGrowth:!!state&&state.capacity<requiredCapacity};
 });
}
/** Complete page envelope for destinations ±signed slippage plus fixed sources.
 * Storage capacity is separate; use planPlacementPages with live page records. */
export function placementPageIds(p:{binPlacement?:BinPlacement;expectedActiveBinId:number;maxActiveBinSlippage:number;binStepBps?:number;targetBinIds:number[];sourceBinIds?:number[]}):number[]{
 guard(p.expectedActiveBinId,p.maxActiveBinSlippage);const mode=placementMode(p.binPlacement),d=mode==='FollowActiveBin'?p.maxActiveBinSlippage:0;
 if(mode==='FollowActiveBin'&&p.binStepBps===undefined)throw Error('FollowActiveBin preparation requires binStepBps');
 rowsValid(p.targetBinIds.map(id=>({id})));
 const pages=new Set<number>();
 for(const target of p.targetBinIds){const low=id(target-d),high=id(target+d);if(p.binStepBps!==undefined){priceQ64(low,p.binStepBps);priceQ64(high,p.binStepBps);}for(let page=Math.floor(low/256);page<=Math.floor(high/256);page++)pages.add(page);}
 for(const source of p.sourceBinIds??[])pages.add(Math.floor(id(source)/256));
 if(pages.size>255)throw Error('Destination envelope exceeds native 255-page context; prepare a smaller signed plan');
 return [...pages].sort((a,b)=>a-b);
}
/** Conservative position headroom, without assuming source bins disappear.
 * A complete move may need less capacity when it burns bins fully; simulation
 * can establish that case. This preparation never weakens a signed minimum. */
export function preparePlacementStorage(p:Parameters<typeof planPlacementPages>[0]&{positionCapacity:number;positionBinIds:number[]}){
 if(!Number.isInteger(p.positionCapacity)||p.positionCapacity<0||p.positionCapacity>2048||p.positionBinIds.length>p.positionCapacity||new Set(p.positionBinIds).size!==p.positionBinIds.length)throw Error('Invalid position capacity snapshot');
 p.positionBinIds.forEach(id);
 const pages=planPlacementPages(p),d=placementMode(p.binPlacement)==='FollowActiveBin'?p.maxActiveBinSlippage:0,events=new Map<number,number>();
 const event=(at:number,n:number)=>events.set(at,(events.get(at)??0)+n);
 for(const target of p.targetBinIds)for(const existing of p.positionBinIds){const delta=existing-target;if(delta>=-d&&delta<=d){event(delta,-1);event(delta+1,1);}}
 const start=p.positionBinIds.length+p.targetBinIds.length;let count=start,max=events.has(-d)?0:start;
 for(const [at,n] of [...events].sort(([a],[b])=>a-b)){count+=n;if(at<=d)max=Math.max(max,count);}
 return {pages,position:{currentCapacity:p.positionCapacity,requiredCapacity:max,needsGrowth:p.positionCapacity<max,exceedsMaximum:max>2048},reservation:false as const};
}
