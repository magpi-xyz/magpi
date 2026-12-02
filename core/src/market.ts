// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {refreshDestinationPlan,placementMode,placementPageIds,resolveDestinationBins,type BinPlacement} from './bin-placement.js';
import {decodeMarket} from './state.js';
export {refreshDestinationPlan,planPlacementPages,preparePlacementStorage,placementPageIds} from './bin-placement.js';
export type {BinPlacement,DestinationPlan,PlacementPageState} from './bin-placement.js';
import {rejectLegacyLiquidityParameters} from './instruction-params.js';
/** Magpi fixed-grid identity, shared quotes and unsigned instruction tooling. */
import {createHash} from "node:crypto";
import {PublicKey} from "@solana/web3.js";
import {PROGRAM_ID,programDataAddress} from "./index.js";
import {rejectLegacyParameterNames} from "./instruction-params.js";
/** Fee ceiling uses PPB (1e9 = 100%); reduction/direction factors use BPS (1e4 = 100%). */
export type RegimeVolatilityConfig = {maxFeeRatePpb:number;filterSeconds:number;decaySeconds:number;reductionBps:number;control:number;maximumAccumulator:number};
export type RegimeAdaptivePolicy = RegimeVolatilityConfig & {kind:"regimeAdaptive";directionSameBps:number};
export type Policy =
  | RegimeAdaptivePolicy
  | {kind:"anchorAdaptive";maxFeeRatePpb:number;edgeBps:number};
/** Exact reciprocal Q64 convention and bounds shared with the native grid.
 * Validates operational ranges before allocating their accounts. */
export function priceQ64(id:number,step:number):bigint {
 if(!Number.isInteger(id)||Math.abs(id)>=524288||!Number.isInteger(step)||step<1||step>500)throw new Error('Invalid absolute price coordinates');
 const q=1n<<64n,max=(1n<<128n)-1n;let power=max/(q+BigInt(step)*q/10000n),value=q,e=Math.abs(id);
 const product=(a:bigint,b:bigint)=>{const n=a*b;if(n>max)throw new Error('Unrepresentable absolute price');return n>>64n;};
 while(e){if(e&1)value=product(value,power);e>>>=1;if(e)power=product(power,power);}
 if(id>0){if(value===0n)throw new Error('Unrepresentable absolute price');value=max/value;}
 if(value<(1n<<32n)||value>(1n<<96n))throw new Error('Unrepresentable absolute price');return value;
}
function integer(n:number,max:number):void {
  if(!Number.isInteger(n)||n<0||n>max) throw new Error("invalid market policy integer");
}
export function encodePolicy(p:Policy,minimum:number):Buffer {
  rejectLegacyParameterNames(p,["cap"]);
  integer(minimum,p.kind==="anchorAdaptive"?990_000_000:100_000_000);integer(p.maxFeeRatePpb,p.kind==="anchorAdaptive"?990_000_000:100_000_000);
  if(minimum>p.maxFeeRatePpb) throw new Error("minimum exceeds cap");
  if(p.kind==="anchorAdaptive") {
    integer(p.edgeBps,10_000);
    const out=Buffer.alloc(8);out[0]=3;out[1]=1;out.writeUInt32LE(p.maxFeeRatePpb,2);out.writeUInt16LE(p.edgeBps,6);return out;
  }
  if(p.kind!=="regimeAdaptive") throw new Error("unsupported market policy");
  for(const n of [p.filterSeconds,p.decaySeconds,p.control,p.maximumAccumulator]) integer(n,0xffff_ffff);
  integer(p.reductionBps,10_000);
  if(p.filterSeconds===0||p.decaySeconds<=p.filterSeconds||p.maximumAccumulator===0) throw new Error("invalid local volatility configuration");
  integer(p.directionSameBps,65535);
  if(p.directionSameBps<10000||p.directionSameBps>40000)throw Error("invalid Regime Adaptive direction factor");
  const out=Buffer.alloc(26);out[0]=5;out[1]=1;
  out.writeUInt32LE(p.maxFeeRatePpb,2);out.writeUInt32LE(p.filterSeconds,6);out.writeUInt32LE(p.decaySeconds,10);
  out.writeUInt16LE(p.reductionBps,14);out.writeUInt32LE(p.control,16);out.writeUInt32LE(p.maximumAccumulator,20);
  out.writeUInt16LE(p.directionSameBps,24);
  return out;
}
/** Exact market allocation shared by monitoring and rent/setup planning. */
export function marketAccountSize(policy:Policy,minimum:number):number {
  return 388 + 1040 + encodePolicy(policy,minimum).length + (policy.kind==='regimeAdaptive'?12:0);
}
export function identityPreimage(a:PublicKey,b:PublicKey,step:number,minimum:number,policy:Policy):Buffer {
  integer(step,500);if(step===0||a.equals(b)) throw new Error("invalid market pair/step");
  const mints=[a.toBuffer(),b.toBuffer()].sort(Buffer.compare);
  const p=encodePolicy(policy,minimum);const terms=Buffer.alloc(8);
  terms.writeUInt16LE(step,0);terms.writeUInt32LE(minimum,2);terms.writeUInt16LE(p.length,6);
  return Buffer.concat([Buffer.from("magpi-market-identity-v1"),...mints,terms,p]);
}
/** Deterministic pool address; deriving it does not imply the pool exists. */
export function marketAddress(a:PublicKey,b:PublicKey,step:number,minimum:number,policy:Policy,program=PROGRAM_ID):PublicKey {
  const digest=createHash("sha256").update(identityPreimage(a,b,step,minimum,policy)).digest();
  return PublicKey.findProgramAddressSync([Buffer.from("magpi-market-v1"),digest],program)[0];
}

/** Fixed-grid snapshot tools. These functions do not register a Jupiter venue,
 * enable production instructions, sign, send or fetch accounts. */
export type MarketAccount = {key:PublicKey;owner:PublicKey;data:Buffer};
export type SnapshotContext = {
  market:MarketAccount;
  baseVault:MarketAccount;quoteVault:MarketAccount;
  pages:MarketAccount[];anchor:MarketAccount[];tokenMints?:MarketAccount[];
  timestamp:bigint;
  /** Coherent captured Solana Clock; required for transfer-fee mint schedules. */
  clock?:MarketAccount;
};
/** input is wallet-gross token atoms; minAmountOut is wallet-net atoms after transfer tax. */
export type QuoteRequest = SnapshotContext & {buyBase:boolean;input:bigint;minAmountOut:bigint};
const uint=(n:bigint,bytes:number):Buffer=>{
  if(typeof n!=="bigint"||n<0n||n>=1n<<BigInt(bytes*8))throw new Error("invalid market integer");
  const out=Buffer.alloc(bytes);for(let i=0;i<bytes;i++){out[i]=Number(n&255n);n>>=8n;}return out;
};
const accountBytes=(a:MarketAccount)=>Buffer.concat([
  a.key.toBuffer(),a.owner.toBuffer(),uint(BigInt(a.data.length),4),a.data,
]);
let wasm:{inspect_hook_metadata:(bytes:Uint8Array)=>number;resolve_hook_meta:(bytes:Uint8Array)=>Uint8Array;quote_transport:(bytes:Uint8Array)=>Uint8Array;gross_funding_rows:(bytes:Uint8Array)=>Uint8Array;anchor_admission_limits:(bytes:Uint8Array)=>Uint8Array;anchor_creation_limits:(bytes:Uint8Array)=>Uint8Array;inspect_mint_admission:(bytes:Uint8Array)=>Uint8Array;inspect_creation_terms:(bytes:Uint8Array)=>Uint8Array;inspect_mint:(bytes:Uint8Array)=>Uint8Array;inspect_token:(bytes:Uint8Array)=>Uint8Array;audit_anchor:(bytes:Uint8Array)=>void;preview_transfer:(bytes:Uint8Array)=>Uint8Array;preview_move:(bytes:Uint8Array)=>Uint8Array;audit_pyth_mark:(bytes:Uint8Array)=>Uint8Array;audit_owner:(bytes:Uint8Array)=>Uint8Array;preview_owner:(bytes:Uint8Array)=>Uint8Array;audit_snapshot:(bytes:Uint8Array)=>Uint8Array;quote_snapshot:(bytes:Uint8Array)=>Uint8Array;plan_exact_in:(bytes:Uint8Array)=>Uint8Array;plan_exact_in_segments:(bytes:Uint8Array)=>Uint8Array;snapshot_revision:(bytes:Uint8Array)=>Uint8Array;preview_shape_funding:(bytes:Uint8Array)=>Uint8Array;preview_funding:(bytes:Uint8Array)=>Uint8Array}|undefined;
function encodeContext(r:SnapshotContext):Buffer {
  if(r.pages.length<1||r.pages.length>255||![0,8].includes(r.anchor.length))
    throw new Error("invalid market snapshot context");
  if(r.timestamp<-(1n<<63n)||r.timestamp>=(1n<<63n))throw new Error("invalid market time");
  if(![0,2].includes((r.tokenMints??[]).length))throw new Error("invalid token mint context");
  const tokenMints=[...(r.tokenMints??[]),...(r.clock?[r.clock]:[])];
  const all=[r.market,r.baseVault,r.quoteVault,...r.pages,...r.anchor,...tokenMints];
  if(all.reduce((n,a)=>n+68+a.data.length,0)>999_900)throw new Error("market snapshot too large");
  const time=Buffer.alloc(8);time.writeBigInt64LE(r.timestamp);
  const input=Buffer.concat([
    ...all.slice(0,3).map(accountBytes),
    uint(BigInt(r.pages.length),4),...r.pages.map(accountBytes),
    uint(BigInt(r.anchor.length),4),...r.anchor.map(accountBytes),
    uint(BigInt(tokenMints.length),4),...tokenMints.map(accountBytes),
    time,
  ]);
  return input;
}
function loadWasm() {
  if(!wasm){
    const src=new URL("../wasm/magpi_wasm.cjs",import.meta.url);
    wasm=require(fileURL(exists(src)?src:new URL("../../wasm/magpi_wasm.cjs",import.meta.url)));
  }
  return wasm!;
}
/** Return execution amounts and, for local policies, prospective state.
 * Local WASM responses append 33 bytes to the 47-byte base receipt. Anchor Adaptive
 * receipts retain their existing 59/60-byte format. No input account is mutated.
 * This is a mathematical quote, not a CU or packet-size guarantee. Simulate the
 * complete transaction, including any other route legs, before signing.
 */
export function quoteSnapshot(r: QuoteRequest) {
  rejectLegacyParameterNames(r,["minimumOutput"]);
  if (typeof r.buyBase !== "boolean" || r.input <= 0n) throw new Error("invalid market swap");
  const input = Buffer.concat([
    encodeContext(r), Buffer.from([r.buyBase ? 1 : 0]),
    uint(r.input, 8), uint(r.minAmountOut, 8),
  ]);
  const out = Buffer.from(loadWasm().quote_snapshot(input));
  const local = out.length === 80 && out[46] === 0;
  const anchorAdaptive = (out.length === 59 || out.length === 60) && out[46] === 1;
  if ((!local && !anchorAdaptive) || (out.length === 60 && out[59] > 1)) {
    throw new Error("invalid market quote response");
  }
  if (local && (out[67] > 1 || out.readBigInt64LE(59) < 0n || out.readBigInt64LE(68) < 0n)) {
    throw new Error("invalid market local quote state");
  }
  return {
    amountOut: out.readBigUInt64LE(0), fee: out.readBigUInt64LE(8),
    protocolFee: out.readBigUInt64LE(16), lpFee: out.readBigUInt64LE(24),
    binsCrossed: out.readUInt16LE(32), activeId: out.readInt32LE(34),
    anchorRevision: out.readBigUInt64LE(38),
    ...(local ? {localState: {
      referenceId: out.readInt32LE(47), reference: out.readUInt32LE(51),
      accumulator: out.readUInt32LE(55), lastTimestamp: out.readBigInt64LE(59),
      initialized: out[67] === 1,
      lastSwapTimestamp: out.readBigInt64LE(68), epochReference: out.readUInt32LE(76),
    }} : {}),
    anchorAdaptive: anchorAdaptive ? {
      feeRate: out.readUInt32LE(47), target: out.readBigUInt64LE(51),
      ...(out.length === 60 ? {fallback: out[59] === 1} : {}),
    } : null,
  };
}

/** Explicit ExactIn plan under Anchor Adaptive strict dust. `input` is what to
 * submit and `residual` of `r.input` stays in the caller's wallet (zero unless
 * the amount sits within one atom of a bin boundary, where the whole amount
 * fails with Dust). Never substitutes the amount: quote and swap `{...r, input}`
 * explicitly, and check `residual` against the caller's intent first. */
export function planExactIn(r: QuoteRequest) {
  rejectLegacyParameterNames(r,["minimumOutput"]);
  if (typeof r.buyBase !== "boolean" || r.input <= 0n) throw new Error("invalid market swap");
  const out = Buffer.from(loadWasm().plan_exact_in(Buffer.concat([
    encodeContext(r), Buffer.from([r.buyBase ? 1 : 0]),
    uint(r.input, 8), uint(r.minAmountOut, 8),
  ])));
  if (out.length !== 24) throw new Error("invalid market exact-in plan");
  const plan = {input: out.readBigUInt64LE(0), residual: out.readBigUInt64LE(8), amountOut: out.readBigUInt64LE(16)};
  if (plan.input <= 0n || plan.input + plan.residual !== r.input) throw new Error("invalid market exact-in plan");
  return plan;
}

/** Compatibility wrapper for one complete mathematical ExactIn plan.
 * No bin-count cap or automatic splitting remains. `bound` is always
 * 'complete'; `remaining` is strict dust only and `needsMore` is false.
 * The historical 'binCap' return type is retained for source compatibility.
 * Inventory errors propagate. This does not predict transaction CU/packet fit:
 * simulate the complete transaction or route before signing.
 * @deprecated Prefer planExactIn; this wrapper retains binsCrossed metadata. */
export function planExactInSegments(r: QuoteRequest) {
  rejectLegacyParameterNames(r,["minimumOutput"]);
  if (typeof r.buyBase !== "boolean" || r.input <= 0n) throw new Error("invalid market swap");
  const out = Buffer.from(loadWasm().plan_exact_in_segments(Buffer.concat([
    encodeContext(r), Buffer.from([r.buyBase ? 1 : 0]),
    uint(r.input, 8), uint(r.minAmountOut, 8),
  ])));
  if (out.length !== 27 || out[26] !== 0) throw new Error("invalid market exact-in segment plan");
  const bound = (['complete', 'binCap'] as const)[out[26]];
  const leg = {input: out.readBigUInt64LE(0), remaining: out.readBigUInt64LE(8), amountOut: out.readBigUInt64LE(16), binsCrossed: out.readUInt16LE(24), bound, needsMore: bound !== 'complete'};
  if (leg.input <= 0n || leg.input + leg.remaining !== r.input) throw new Error("invalid market exact-in segment plan");
  return leg;
}

import {createRequire} from "node:module";
import {existsSync as exists} from "node:fs";
import {fileURLToPath as fileURL} from "node:url";
import {TransactionInstruction,type AccountMeta} from "@solana/web3.js";
const require=createRequire(import.meta.url);
/** Program limit on resolved transfer-hook extras in one instruction, across both assets. */
export const MAX_HOOK_EXTRAS = 12;
export function assertHookExtraCount(count: number): void {
  if (count > MAX_HOOK_EXTRAS) {
    throw new Error(`TokenUnsupported: transfer hooks require ${count} extra accounts across both assets. The maximum per instruction is ${MAX_HOOK_EXTRAS}.`);
  }
}
/** Quote and bind that exact snapshot context into native instruction bytes.
 * Refresh after any earlier route leg changes a source or this market. */
export function swapFromSnapshot(r:QuoteRequest,user:PublicKey,userBase:PublicKey,userQuote:PublicKey,hookAccounts:AccountMeta[]=[]) {
  if(arguments.length>5||!Array.isArray(hookAccounts))throw Error("Swap expiry argument was removed; pass hook accounts as the fifth argument");
  const result=quoteSnapshot(r);
  const hookMints = (r.tokenMints ?? []).filter(mint => inspectMintAdmission(mint, r.clock?.data.readBigUInt64LE(16) ?? 0n).activeHook);
  if (hookMints.length && !hookAccounts.length) throw Error("Transfer hook requires explicit account resolution");
  // A successful swap moves both assets. Each active hook contributes two fixed
  // metas (program and validation PDA), even when its extra-meta list is empty.
  assertHookExtraCount(hookAccounts.length - 2 * hookMints.length);
  const meta=(pubkey:PublicKey,isWritable=false,isSigner=false):AccountMeta=>({pubkey,isWritable,isSigner});
  const instruction=new TransactionInstruction({programId:PROGRAM_ID,
    keys:[meta(user,false,true),meta(r.market.key,true),
      meta(r.baseVault.key,true),meta(r.quoteVault.key,true),meta(userBase,true),meta(userQuote,true),meta(r.baseVault.owner),meta(r.quoteVault.owner),
      // Settlement-record accounts (fixed): the event authority and this program.
      meta(EVENT_AUTHORITY),meta(PROGRAM_ID),
      ...(r.tokenMints??[]).map(a=>meta(a.key)),
      ...hookAccounts,...r.anchor.map(a=>meta(a.key)),...r.pages.map(a=>meta(a.key,true))],
    data:Buffer.concat([Buffer.from(MAGPI_IDL.instructions.find(i=>i.name==='swap')!.discriminator),
      Buffer.from([r.buyBase?1:0]),uint(r.input,8),uint(r.minAmountOut,8)]),
  });
  return {quote:result,instruction};
}

import {MAGPI_IDL} from "./idl.js";
import {EVENT_AUTHORITY} from "./events.js";
export {MAGPI_IDL};
export type MagpiInstructionName=typeof MAGPI_IDL.instructions[number]["name"];
type WireType=string|{option:WireType}|{vec:WireType}|{array:readonly [WireType,number]}|{defined:{name:string}};
function encodeWire(type:WireType,value:unknown):Buffer {
  if(type==="bytes"){
    const bytes=Buffer.isBuffer(value)||value instanceof Uint8Array?Buffer.from(value):Array.isArray(value)&&value.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?Buffer.from(value):null;
    if(!bytes||bytes.length>16384)throw new Error("invalid market byte vector");
    return Buffer.concat([uint(BigInt(bytes.length),4),bytes]);
  }
  if(typeof type==="string"){
    if(type==="pubkey"){
      if(!(value instanceof PublicKey))throw new Error("expected public key");return value.toBuffer();
    }
    if(type==="bool"){
      if(typeof value!=="boolean")throw new Error("expected boolean");return Buffer.from([value?1:0]);
    }
    const match=/^([ui])(8|16|32|64|128)$/.exec(type);
    if(!match)throw new Error("unsupported market wire type");
    if(typeof value!=="bigint"&&!(typeof value==="number"&&Number.isSafeInteger(value)))throw new Error("expected exact integer");
    let n=BigInt(value);const bits=BigInt(match[2]),bytes=Number(bits)/8;
    if(match[1]==="i"){
      if(n<-(1n<<(bits-1n))||n>=(1n<<(bits-1n)))throw new Error("signed integer overflow");
      if(n<0n)n+=1n<<bits;
    }
    return uint(n,bytes);
  }
  if("option" in type)return value===null?Buffer.from([0]):Buffer.concat([Buffer.from([1]),encodeWire(type.option,value)]);
  if("defined" in type){
    const definition=MAGPI_IDL.types.find(t=>t.name===type.defined.name);
    if(!definition)throw new Error("invalid market struct");
    // Field-less enums (ClaimSide) are one u8 variant index, named by variant.
    if("variants" in definition.type){
      const index=definition.type.variants.findIndex(v=>v.name===value);
      if(index<0)throw new Error("invalid Magpi enum variant");
      return Buffer.from([index]);
    }
    const fields=definition.type.fields;
    if(typeof value!=="object"||value===null||Array.isArray(value))throw new Error("invalid market struct");
    const record=value as Record<string,unknown>;
    if(Object.keys(record).some(key=>!fields.some(f=>f.name===key)))throw new Error("unknown market struct field");
    return Buffer.concat(fields.map(f=>encodeWire(f.type as WireType,record[f.name])));
  }
  const list=Array.isArray(value)?value:Buffer.isBuffer(value)?[...value]:null;
  if(!list)throw new Error("expected Magpi array");
  if("vec" in type){
    if(list.length>(type.vec==='u8'?71683:2048))throw new Error("Magpi vector exceeds client bound");
    return Buffer.concat([uint(BigInt(list.length),4),...list.map(v=>encodeWire(type.vec,v))]);
  }
  if(list.length!==type.array[1])throw new Error("Magpi array length");
  return Buffer.concat(list.map(v=>encodeWire(type.array[0],v)));
}
/** Complete Magpi native ABI, including create/grow/fund/reshape/claim/
 * withdraw/close. Typed instruction names; exact integer encoding and account
 * privileges come from the generated IDL, not handwritten duplicate schemas.
 * Remaining accounts are the validated token/source/page context in native order.
 * This constructs one instruction and never silently splits a management action. */
export function buildMagpiInstruction(
 name:MagpiInstructionName | "open_position" | "close_position_to_owner" | "add_liquidity_single" | "remove_liquidity_single" | "claim_swap_fee_unbounded",accounts:Record<string,PublicKey>,args:Record<string,unknown>,remaining:AccountMeta[]=[],
):TransactionInstruction {
 if(name==='move_liquidity'&&args.args&&typeof args.args==='object')args={...args,args:{...args.args as Record<string,unknown>,sync:(args.args as Record<string,unknown>).sync??null}};
 if(['add_liquidity','move_liquidity','compound_fees'].includes(name)&&args.args&&typeof args.args==='object')args={...args,args:{...(args.args as Record<string,unknown>),bin_placement:placementMode((args.args as Record<string,unknown>).bin_placement as BinPlacement|undefined)}};
 // Client convenience names emit only the canonical on-chain instructions.
 // Reject unknown keys before translation; do not silently drop signed intent.
 const only=(value:Record<string,unknown>,keys:string[])=>{
  if(Object.keys(value).some(k=>!keys.includes(k)))throw new Error("unknown Magpi argument");
 };
 if(name==='open_position'||name==='close_position_to_owner'){
  const close=name==='close_position_to_owner';
  only(args,close?[]:['position_id','bin_capacity']);
  only(accounts,name==='open_position'?['owner','pool','position','system_program']:['owner','position','system_program']);
  const mapped={...accounts};
  if(close){delete mapped.system_program;mapped.rent_recipient=accounts.owner;}
  else mapped.payer=accounts.owner;
  const target=name==='open_position'?'initialize_position':'close_position';
  return buildMagpiInstruction(target,mapped,args,remaining);
 }
 // Retired ABI 38 argument names never silently map onto the ABI 40 wire.
 rejectLegacyParameterNames(args,['side','removal_rows','deposit_rows','source_rows','target_rows','allow_refund']);
 if(args.args&&typeof args.args==='object')rejectLegacyParameterNames(args.args,['deposit_rows','source_rows','target_rows','allow_refund','min_shares']);
 if(name==='claim_swap_fee'||name==='claim_swap_fee_unbounded'){
  if(['min_base_amount','min_quote_amount','minimumNetBase','minimumNetQuote','minimumNet'].some(k=>k in args))throw Error('Claim receipt minima are no longer supported');
 }
 if(name==="claim_swap_fee_unbounded"){
  // Claim everything of both assets: maxima at u64::MAX, no receipt minima.
  only(args,["ids"]);
  return buildMagpiInstruction("claim_swap_fee",accounts,{...args,max_base_amount:U64_MAX,max_quote_amount:U64_MAX},remaining);
 }
 if(name==="remove_liquidity_single"){
  only(args,["bin_id","burn","min_base_amount","min_quote_amount"]);
  return buildMagpiInstruction("remove_liquidity",accounts,{removal_bins:[{id:args.bin_id,shares:args.burn}],principal_credit_base:0n,principal_credit_quote:0n,min_base_amount:args.min_base_amount,min_quote_amount:args.min_quote_amount},remaining);
 }
 if(name==="add_liquidity_single"){
  only(args,["args"]);
  const a=args.args as Record<string,unknown>;
  if(!a||typeof a!=="object"||Array.isArray(a))throw new Error("invalid funding arguments");
  only(a,["bin_id","expected_active_bin_id","max_active_bin_slippage","max_base_amount","max_quote_amount","bin_placement"]);
  return buildMagpiInstruction("add_liquidity",accounts,{args:{...(a.bin_placement!==undefined?{bin_placement:a.bin_placement}:{}),expected_active_bin_id:a.expected_active_bin_id,max_active_bin_slippage:a.max_active_bin_slippage,max_base_amount:a.max_base_amount,max_quote_amount:a.max_quote_amount,target_bins:[{id:a.bin_id,weight:1}]}},remaining);
 }
 if(name==='claim_swap_fee' && 'ids' in args) {
  if('bin_ids' in args)throw new Error("provide IDs or encoded bin_ids, not both");
  const {ids,...rest}=args;
  args={...rest,bin_ids:encodeBinIds(ids as number[])};
 }
 // Typed client plans become the one compact pair wire. No native format detection.
 const typedTargets=(rows:unknown,allowEmpty:boolean)=>{
  if(!Array.isArray(rows)||!rows.every(r=>r&&typeof r==='object'))return null;
  for(const r of rows as Record<string,unknown>[])only(r,['id','weight']);
  if(rows.length===0){if(!allowEmpty)throw new Error("invalid funding bin count");return Buffer.alloc(0);}
  return encodeTargetBins(rows as {id:number;weight:number}[]);
 };
 if(name==='add_liquidity'||name==='compound_fees') {
  const a=args.args as Record<string,unknown>;
  const encoded=a?typedTargets(a.target_bins,false):null;
  if(encoded)args={...args,args:{...a,target_bins:encoded}};
 }
 if(name==='remove_liquidity' && Array.isArray(args.removal_bins)) {
  const rows=args.removal_bins as {id:number;shares:bigint}[];
  for(const r of rows)only(r,['id','shares']);
  args={...args,removal_bins:encodeRemovalBins(rows)};
 }
 if(name==='move_liquidity') {
  const a=args.args as Record<string,unknown>;
  if(a && Array.isArray(a.source_bins)) {
   const rows=a.source_bins as {id:number;fraction_ppm:number}[];
   for(const r of rows)only(r,['id','fraction_ppm']);
   args={...args,args:{...a,source_bins:rows.length?encodeMoveSources(rows.map(r=>({id:r.id,fractionPpm:r.fraction_ppm}))):Buffer.alloc(0)}};
  }
  const b=args.args as Record<string,unknown>;
  const encoded=b?typedTargets(b.target_bins,true):null;
  if(encoded)args={...args,args:{...b,target_bins:encoded}};
 }
 const definition=MAGPI_IDL.instructions.find(i=>i.name===name);
 if(!definition)throw new Error("unsupported Magpi instruction");
 if(Object.keys(args).some(key=>!definition.args.some(a=>a.name===key)))throw new Error("unknown Magpi argument");
 if(Object.keys(accounts).some(key=>!definition.accounts.some(a=>a.name===key)))throw new Error("unknown Magpi account");
 const keys=definition.accounts.map(a=>{
   const fixed="address" in a&&typeof a.address==="string"?new PublicKey(a.address):undefined;
   const key=accounts[a.name]??fixed;
   if(key===undefined&&"optional" in a&&a.optional)return {pubkey:PROGRAM_ID,isWritable:false,isSigner:false};
   if(!(key instanceof PublicKey)||(fixed&&!key.equals(fixed)))throw new Error(`invalid account ${a.name}`);
   let isWritable:boolean="writable" in a&&a.writable;
   // IDL defaults remain conservative for generic clients. Only narrow a token
   // slot when instruction arguments prove that its asset cannot transfer.
   const base=a.name==='base_vault'||a.name==='user_base_token_account'||a.name==='treasury_base_token_account';
   const quote=a.name==='quote_vault'||a.name==='user_quote_token_account'||a.name==='treasury_quote_token_account';
   if(base||quote){
    const params=args.args as Record<string,unknown>|undefined;
    // A claim pays at most its maximum; a deposit debits at most its maximum.
    if((name==='claim_swap_fee'||name==='collect_protocol_fees')&&args[base?'max_base_amount':'max_quote_amount']===0n)isWritable=false;
    if(name==='add_liquidity'&&params?.[base?'max_base_amount':'max_quote_amount']===0n)isWritable=false;
   }
   return {pubkey:key,isWritable,isSigner:("signer" in a&&a.signer)||(name==='resize_position_capacity'&&a.name==='rent_account'&&Number(args.capacity_delta)>0)};
 });
 return new TransactionInstruction({programId:PROGRAM_ID,keys:[...keys,...remaining],
  data:Buffer.concat([Buffer.from(definition.discriminator),...definition.args.map(a=>encodeWire(a.type as WireType,args[a.name]))])});
}
export function pageAddress(market:PublicKey,page:number){
 const id=encodeWire("i16",page);return PublicKey.findProgramAddressSync([Buffer.from("magpi-page-v1"),market.toBuffer(),id],PROGRAM_ID)[0];
}
export function positionAddress(market:PublicKey,owner:PublicKey,id:bigint){return PublicKey.findProgramAddressSync([Buffer.from("magpi-position-v1"),market.toBuffer(),owner.toBuffer(),uint(id,8)],PROGRAM_ID)[0];}
export function vaultAddress(market:PublicKey,mint:PublicKey){return PublicKey.findProgramAddressSync([Buffer.from("magpi-vault-v1"),market.toBuffer(),mint.toBuffer()],PROGRAM_ID)[0];}

export function anchorRevisionFromSnapshot(r:SnapshotContext){
  const revision=Buffer.from(loadWasm().snapshot_revision(encodeContext(r)));
  if(revision.length!==8||revision.readBigUInt64LE(0)===0n)throw Error('anchor revision required');
  return revision.readBigUInt64LE(0);
}

const U64_MAX=(1n<<64n)-1n;
/** Draw or claim everything of an asset: the native `u64::MAX` sentinel. */
export const ALL=U64_MAX;
/** Native `u16` target weight bound (`1..=65535`). */
export const MAX_WEIGHT=65535;
/** Shared `(bin ID, value)` pair codec: one
 * `i32` first ID, canonical LEB128 ID deltas and values. Plain short form for
 * at most 64 rows; the column form (tag 127, or 128 with a `u16` count for
 * 65..=2048 rows) carries the delta column then the value column, each
 * optionally run-length encoded as `(span, value)` runs. The shorter form is
 * emitted, as the Rust encoder does, so wire bytes match native builders. */
function encodePairs(rows:readonly {id:number;value:bigint}[]):Buffer {
  if(rows.length===0||rows.length>2048)throw new Error("invalid funding bin count");
  const varint=(n:bigint)=>{uint(n,8);const a:number[]=[];do{const b=Number(n&127n);n>>=7n;a.push(b|(n?128:0));}while(n);return a;};
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    if(!Number.isInteger(r.id)||r.id< -2147483648||r.id>2147483647||(i>0&&r.id<=rows[i-1].id))throw new Error("invalid funding IDs");
  }
  const deltas=rows.slice(1).map((r,i)=>BigInt(r.id)-BigInt(rows[i].id)),values=rows.map(r=>r.value);
  const first=Buffer.alloc(4);first.writeInt32LE(rows[0].id);
  const wide=rows.length>64;
  const columns=(compress:boolean)=>{
    const header=Buffer.alloc(wide?8:7);header[0]=wide?128:127;
    if(wide)header.writeUInt16LE(rows.length,1);else header[1]=rows.length;
    first.copy(header,wide?3:2);
    const encoded:number[]=[];
    [deltas,values].forEach((column,c)=>{
      const raw=column.flatMap(varint),runs:number[]=[];
      for(let i=0;i<column.length;){let end=i+1;while(end<column.length&&column[end]===column[i])end++;
        runs.push(...(wide?varint(BigInt(end-i)):[end-i]),...varint(column[i]));i=end;}
      if(compress&&runs.length<raw.length){header[header.length-1]|=1<<c;encoded.push(...runs);}else encoded.push(...raw);
    });
    return Buffer.concat([header,Buffer.from(encoded)]);
  };
  // Wide lists have no plain form: their baseline is the uncompressed column form.
  const plain=wide?columns(false):Buffer.from([rows.length,...first,...rows.flatMap((r,i)=>[...(i?varint(deltas[i-1]):[]),...varint(r.value)])]);
  const compressed=columns(true);
  return compressed.length<plain.length?compressed:plain;
}
/** Decode the pair wire for inspection and parity; rejects noncanonical varints,
 * empty or unsorted lists, bad flags and trailing bytes exactly as native does. */
export function decodePairs(data:Buffer):{id:number;value:bigint}[] {
  if(data.length<6||data.length>8+2048*10+2047*5)throw Error('Invalid pair wire');
  let offset=0;
  const take=():bigint=>{
    if(offset>=data.length)throw Error('Truncated pair wire');
    const first=data[offset++];if(first<128)return BigInt(first);
    let value=BigInt(first&127);
    for(let i=1;i<10;i++){
      if(offset>=data.length)throw Error('Truncated pair wire');
      const byte=data[offset++];if(i===9&&byte>1)throw Error('Invalid pair varint');
      value|=BigInt(byte&127)<<BigInt(7*i);
      if(!(byte&128)){if(byte===0)throw Error('Invalid pair varint');return value;}
    }
    throw Error('Invalid pair varint');
  };
  const next=(id:number,delta:bigint)=>{if(delta===0n||delta>0xffffffffn)throw Error('Invalid pair delta');const n=id+Number(delta);if(n>2147483647)throw Error('Invalid pair delta');return n;};
  const tag=data[0];let rows:{id:number;value:bigint}[];
  if(tag===127||tag===128){
    const wide=tag===128,count=wide?data.readUInt16LE(1):data[1],firstAt=wide?3:2;
    if(data.length<firstAt+5)throw Error('Truncated pair wire');
    const flags=data[firstAt+4];
    if(count===0||count>2048||(wide&&count<=64)||(!wide&&(count>64||flags===0))||(flags&~3)!==0||(count===1&&(flags&1)!==0))throw Error('Invalid pair columns');
    rows=Array.from({length:count},()=>({id:data.readInt32LE(firstAt),value:0n}));offset=firstAt+5;
    for(const column of [0,1]){
      let i=column===0?1:0,previous:bigint|null=null;
      while(i<count){
        let span=1;
        if(flags&(1<<column)){if(wide)span=Number(take());else{if(offset>=data.length)throw Error('Truncated pair wire');span=data[offset++];}}
        if(span===0||span>count-i)throw Error('Invalid pair run');
        const value=take();
        if(flags&(1<<column)&&previous===value)throw Error('Invalid pair run');
        previous=value;
        for(let j=i;j<i+span;j++){if(column===0)rows[j].id=next(rows[j-1].id,value);else rows[j].value=value;}
        i+=span;
      }
    }
  }else{
    const count=tag;if(count===0||count>64)throw Error('Invalid pair count');
    let id=data.readInt32LE(1);offset=5;rows=[];
    for(let i=0;i<count;i++){if(i)id=next(id,take());rows.push({id,value:take()});}
  }
  if(offset!==data.length)throw Error('Trailing pair bytes');
  return rows;
}
/** One `u16` weight per target bin for deposit, move and compound targets. The
 * live active bin decides each bin's asset at execution: bins above it take
 * base, below it quote, and the active bin both in its own ratio. */
export type TargetBin={id:number;weight:number};
export function encodeTargetBins(rows:readonly TargetBin[]):Buffer {
  for(const r of rows)if(!Number.isInteger(r.weight)||r.weight<1||r.weight>MAX_WEIGHT)throw new Error("invalid target weight");
  return encodePairs(rows.map(r=>({id:r.id,value:BigInt(r.weight)})));
}
export function decodeTargetBins(data:Buffer):TargetBin[] {
  return decodePairs(data).map(r=>{if(r.value===0n||r.value>BigInt(MAX_WEIGHT))throw Error('Invalid target weight');return {id:r.id,weight:Number(r.value)};});
}
/** Compact exact-share withdrawal rows; empty rows encode as empty bytes (a
 * withdrawal from principal credit alone). */
export function encodeRemovalBins(rows:readonly {id:number;shares:bigint}[]):Buffer {
  if(rows.length===0)return Buffer.alloc(0);
  for(const r of rows)if(typeof r.shares!=='bigint'||r.shares===0n)throw new Error("invalid removal shares");
  return encodePairs(rows.map(r=>({id:r.id,value:r.shares})));
}
export function decodeRemovalBins(data:Buffer):{id:number;shares:bigint}[] {
  if(data.length===0)return [];
  return decodePairs(data).map(r=>{if(r.value===0n)throw Error('Invalid removal shares');return {id:r.id,shares:r.value};});
}
/** Scale one weight vector into `1..=65535` keeping ratios as far as `u16`
 * precision allows; a nonzero raw weight never rounds to zero. */
export function fitTargetWeights(raw:readonly bigint[]):number[] {
  if(raw.some(w=>typeof w!=='bigint'||w<0n))throw Error('Invalid raw target weights');
  const gcd=(x:bigint,y:bigint):bigint=>{while(y){const r=x%y;x=y;y=r;}return x;};
  const divisor=raw.reduce(gcd,0n);
  if(divisor===0n)throw Error('No nonzero target weight');
  const reduced=raw.map(w=>w/divisor),max=reduced.reduce((a,b)=>a>b?a:b,0n);
  const limit=BigInt(MAX_WEIGHT);
  return reduced.map(w=>w===0n?0:Number(max<=limit?w:(w*limit/max)||1n));
}
/** Shape weights ranked from the active bin:
 * each side of `active` ranks its bins nearest first; the active bin takes rank
 * 0 of both sides. On chain its one weight splits between the sides by its live
 * value mix, so it holds one bin's worth of its rank. Shapes: 0 spot, 1 curve
 * (nearest heaviest), 2 bid-ask (farthest heaviest), 3 hybrid. */
export function shapeTargetWeights(shape:0|1|2|3,ids:readonly number[],active:number):TargetBin[] {
  if(![0,1,2,3].includes(shape)||!Number.isInteger(active))throw Error('invalid shape');
  if(ids.length<1||ids.length>2048||ids.some((x,i)=>!Number.isInteger(x)||x< -2147483648||x>2147483647||(i>0&&x<=ids[i-1])))throw Error('invalid shape IDs');
  const raw=(n:number,i:number)=>shape===0?1:shape===1?n-i:shape===2?i+1:n+1+2*(i+1);
  const above=ids.filter(id=>id>=active).length,below=ids.filter(id=>id<=active).length;
  return ids.map(id=>{
    if(id>=active){const rank=ids.filter(x=>x>=active&&x<id).length;return {id,weight:raw(above,rank)};}
    const rank=ids.filter(x=>x<=active&&x>id).length;return {id,weight:raw(below,rank)};
  });
}
type AmountRow={id:number;base:bigint;quote:bigint};
function amountRows(rows:readonly AmountRow[],active:number):{funded:AmountRow[];a:AmountRow|undefined} {
  if(!rows.length||rows.length>2048||rows.some((r,i)=>!Number.isInteger(r.id)||typeof r.base!=='bigint'||typeof r.quote!=='bigint'||r.base<0n||r.quote<0n||(i>0&&r.id<=rows[i-1].id)))throw Error('Invalid amount rows');
  if(rows.some(r=>(r.id>active&&r.quote!==0n)||(r.id<active&&r.base!==0n)))throw Error('Amount on the wrong side of the active bin');
  const funded=rows.filter(r=>r.base!==0n||r.quote!==0n);
  if(!funded.length)throw Error('No funded row');
  return {funded,a:funded.find(r=>r.id===active)};
}
/** Weights from a plan whose active row is funded on at most one side. One
 * weight serves both sides of the active bin, so an active row funded on one
 * side while the other side has rows cannot be expressed directly. Its amount
 * folds into the nearest same-side row, keeping the other asset's shape exact;
 * with no same-side row
 * it stays the sole row of its side, and on chain the active bin takes that
 * asset by its weight's share of its live mix (accepted in its ratio or
 * spilled). Each side is fitted separately. */
function oneSidedTargetWeights(funded:AmountRow[],a:AmountRow|undefined,active:number):TargetBin[] {
  const baseSide=funded.some(r=>r.id>active),quoteSide=funded.some(r=>r.id<active);
  let sides=funded;
  if(a&&((a.base!==0n&&quoteSide)||(a.quote!==0n&&baseSide))){
    const base=a.base!==0n;
    const neighbour=base?funded.filter(r=>r.id>active)[0]:funded.filter(r=>r.id<active).at(-1);
    if(neighbour)sides=funded.filter(r=>r.id!==active).map(r=>r!==neighbour?r:{...r,base:r.base+a.base,quote:r.quote+a.quote});
  }
  const fit=(side:AmountRow[],base:boolean)=>{const w=fitTargetWeights(side.map(r=>base?r.base:r.quote));return side.map((r,i)=>({id:r.id,weight:w[i]}));};
  const upper=sides.filter(r=>r.id>active||(r.id===active&&r.base!==0n)),lower=sides.filter(r=>r.id<active||(r.id===active&&r.quote!==0n));
  return [...(lower.length?fit(lower,false):[]),...(upper.length?fit(upper,true):[])].sort((x,y)=>x.id-y.id);
}
/** Translate an exact per-bin amount plan (atoms) into target weights that
 * reproduce it. Base amounts count on bins at or above `active`, quote amounts
 * at or below it; an amount on the wrong side rejects. On chain the active
 * bin's one weight splits between the sides by its live value mix, so a
 * two-asset active row is expressed in value at the active bin's price (bin
 * `step`): base amounts weigh `base * price`, quote amounts `quote`, and the
 * active row its whole value. Its amounts are reproduced when they are in the
 * active bin's live ratio; otherwise it takes the same value in its own mix and
 * each side's other rows keep their proportions. Rounding to `u16`, and the
 * chain's 1/1024 split (coarse for an active bin beyond about 90/10), can move
 * rows; preview before signing. */
export function targetWeightsFromAmounts(rows:readonly AmountRow[],active:number,step:number):TargetBin[] {
  const {funded,a}=amountRows(rows,active);
  if(a&&a.base!==0n&&a.quote!==0n){
    const price=priceQ64(active,step),one=1n<<64n;
    const raw=funded.map(r=>r.id===active?r.base*price+r.quote*one:r.id>active?r.base*price:r.quote*one);
    const w=fitTargetWeights(raw);return funded.map((r,i)=>({id:r.id,weight:w[i]}));
  }
  return oneSidedTargetWeights(funded,a,active);
}
/** Translate per-side shape amounts (any common scale per side, e.g. a shape's
 * virtual amounts) into weights that keep each side's shape and count the
 * active bin once: each side is expressed relative to its active row, so the
 * active weight is one bin of each side's shape and on chain splits between the
 * sides by its live value mix. Unlike `targetWeightsFromAmounts` this
 * needs no price and does not reproduce atom amounts at the active bin. */
export function shapeWeightsFromSideAmounts(rows:readonly AmountRow[],active:number):TargetBin[] {
  const {funded,a}=amountRows(rows,active);
  if(a&&a.base!==0n&&a.quote!==0n){
    const raw=funded.map(r=>r.id===active?r.base*r.quote:r.id>active?r.base*a.quote:r.quote*a.base);
    const w=fitTargetWeights(raw);return funded.map((r,i)=>({id:r.id,weight:w[i]}));
  }
  return oneSidedTargetWeights(funded,a,active);
}
/** Exact position allocation (`MGPIPS01`: 216-byte header including a 64-byte zero reserve, 92 bytes per entry). */
export function positionAccountSize(capacity:number):number {
  if(!Number.isInteger(capacity)||capacity<0||capacity>2048)throw Error('Invalid position capacity');
  return 216+92*capacity;
}

export type MoveSourceBin={id:number;fractionPpm:number};
/** Uniform fractions are encoded once; arbitrary per-source fractions remain supported. */
export function encodeMoveSources(rows:MoveSourceBin[]):Buffer {
  if(rows.length===0||rows.length>2048)throw new Error("invalid move source count");
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    if(!Number.isInteger(r.id)||r.id< -2147483648||r.id>2147483647||(i>0&&r.id<=rows[i-1].id))throw new Error("invalid source IDs");
    integer(r.fractionPpm,1_000_000);if(r.fractionPpm===0)throw new Error("zero source fraction");
  }
  const uniform=rows.every(r=>r.fractionPpm===rows[0].fractionPpm),first=Buffer.alloc(4);first.writeInt32LE(rows[0].id);
  const out:number[]=[...(rows.length<=64?[rows.length]:[128,rows.length&255,rows.length>>8]),Number(uniform),...first];
  const put=(n:bigint)=>{do{const byte=Number(n&127n);n>>=7n;out.push(byte|(n===0n?0:128));}while(n!==0n);};
  if(uniform)put(BigInt(rows[0].fractionPpm));
  rows.forEach((r,i)=>{if(i>0)put(BigInt(r.id)-BigInt(rows[i-1].id));if(!uniform)put(BigInt(r.fractionPpm));});
  if(rows.length>1){
    const stride=BigInt(rows[1].id)-BigInt(rows[0].id);
    if(rows.slice(1).every((r,i)=>BigInt(r.id)-BigInt(rows[i].id)===stride)){
      const compact:number[]=[129,rows.length&255,rows.length>>8,Number(uniform),...first];
      const putCompact=(n:bigint)=>{do{const byte=Number(n&127n);n>>=7n;compact.push(byte|(n===0n?0:128));}while(n!==0n);};
      putCompact(stride);
      if(uniform)putCompact(BigInt(rows[0].fractionPpm));else rows.forEach(r=>putCompact(BigInt(r.fractionPpm)));
      if(compact.length<out.length)return Buffer.from(compact);
    }
  }
  return Buffer.from(out);
}

/** Authenticated snapshot estimate. Positive wallet deltas spend atoms; negative
 * deltas return conversion surplus. Position/wallet limits and landing state
 * remain execution checks. This is not a transaction success guarantee. */
function decodeFundingPreview(out:Buffer) {
  if(out.length<57)throw new Error("invalid shape preview response");
  let offset=0;
  const i32=()=>{const n=out.readInt32LE(offset);offset+=4;return n;};
  const u=(bytes:number)=>{if(offset+bytes>out.length)throw new Error("truncated preview");let n=0n;for(let i=0;i<bytes;i++)n|=BigInt(out[offset++])<<BigInt(8*i);return n;};
  const activeId=i32(),count=Number(u(4));if(count>2048)throw new Error("invalid preview bins");
  const rows=Array.from({length:count},()=>({id:i32(),budgetBase:u(8),budgetQuote:u(8),principalBase:u(8),principalQuote:u(8),shares:u(16)}));
  // Legacy field names: positive means wallet DEBIT; negative means receipt.
  // Unused input budget subtracts only the positive debit, not received output.
  const walletBaseDelta=BigInt.asIntN(128,u(16)),walletQuoteDelta=BigInt.asIntN(128,u(16));
  const unusedBaseBudget=u(8),unusedQuoteBudget=u(8),present=Number(u(1));if(present>1)throw new Error("invalid preview conversion");
  let conversion=null;
  if(present){const buy=Number(u(1));if(buy>1)throw new Error("invalid preview direction");conversion={buyBase:buy===1,input:u(8),output:u(8),fee:u(8),protocolFee:u(8),lpFee:u(8)};}
  if(offset!==out.length)throw new Error("trailing preview bytes");
  return {activeId,rows,walletBaseDelta,walletQuoteDelta,unusedBaseBudget,unusedQuoteBudget,conversion};
}
/** Passive funding applies proportional issuance and never converts inventory. */
export function previewShapeFunding(r:SnapshotContext,p:{ids:number[];expectedActiveBinId:number;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint;shape:number}) {
 rejectLegacyLiquidityParameters(p);
  if(p.ids.length===0||p.ids.length>64)throw new Error("invalid shape bin count");
  const signed=(n:number)=>{if(!Number.isInteger(n)||n< -2147483648||n>2147483647)throw new Error("invalid bin ID");const b=Buffer.alloc(4);b.writeInt32LE(n);return b;};
  integer(p.maxActiveBinSlippage,0xffff_ffff);integer(p.shape,3);
  return decodeFundingPreview(Buffer.from(loadWasm().preview_shape_funding(Buffer.concat([
    encodeContext(r),uint(BigInt(p.ids.length),4),...p.ids.map(signed),signed(p.expectedActiveBinId),
    uint(BigInt(p.maxActiveBinSlippage),4),uint(p.maximumBase,8),uint(p.maximumQuote,8),Buffer.from([p.shape]),uint(0n,8),
  ]))));
}
/** Plan shaped funding off-chain: the same weights the preview ranks from the
 * live active bin, pinned to that bin. Native funding rechecks the cursor,
 * allocates by weight and applies live acceptance. Replan after movement. */
export function planShapeFunding(r:SnapshotContext,p:{ids:number[];expectedActiveBinId:number;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint;shape:number}) {
 rejectLegacyLiquidityParameters(p);
 const preview=previewShapeFunding(r,p);
 const targets=shapeTargetWeights(p.shape as 0|1|2|3,p.ids,preview.activeId);
 if(preview.rows.length!==targets.length||preview.rows.some((row,i)=>row.id!==targets[i].id))throw Error('shape preview rows differ from targets');
 return {preview,expectedActiveBinId:preview.activeId,maxActiveBinSlippage:0,targets,
  maximumBase:p.maximumBase,maximumQuote:p.maximumQuote};
}

/** Template selection is client-side; the native move allocates the actually
 * released balances (and drawn credit) by these weights around the live active
 * bin and compounds only the authenticated source fees. A target at the active
 * bin counts once, its weight split by that bin's live value mix, and takes
 * both assets in that bin's own ratio; its excess spills to the same side, so
 * no live inventory read is needed to choose a side here. */
export function planShapeMove(p:{sync?:MoveSync;expectedActiveBinId:number;maxActiveBinSlippage:number;active:number;sourceIds:number[];targetIds:number[];fractionPpm:number;shape:0|1|2|3}) {
 rejectLegacyLiquidityParameters(p);
 const ids=(values:number[])=>{
  if(values.length<1||values.length>2048||values.some((x,i)=>!Number.isInteger(x)||x< -2147483648||x>2147483647||(i>0&&x<=values[i-1])))throw Error('invalid shape IDs');
 };
 ids(p.sourceIds);ids(p.targetIds);integer(p.maxActiveBinSlippage,0xffff_ffff);integer(p.fractionPpm,1_000_000);
 if(!Number.isInteger(p.active)||!Number.isInteger(p.expectedActiveBinId)||Math.abs(p.active-p.expectedActiveBinId)>p.maxActiveBinSlippage||p.fractionPpm===0||![0,1,2,3].includes(p.shape))throw Error('invalid shape move');
 if(p.sync&&p.active!==p.expectedActiveBinId)throw Error('Sync requires exact expected active');
 return {...(p.sync?{sync:p.sync}:{}),expectedActiveBinId:p.active,maxActiveBinSlippage:0,sources:p.sourceIds.map(id=>({id,fractionPpm:p.fractionPpm})),targets:shapeTargetWeights(p.shape,p.targetIds,p.sync?.targetActiveBinId??p.active)};
}

/** Snapshot deposit preview: allocation by weight around the live active bin,
 * the active bin's weight split by its live value mix, its own-ratio
 * acceptance, same-side spill and per-row issuance.
 * `rows[].budgetBase/budgetQuote` are the allocated amounts; `principal*` and
 * `shares` what issuance accepts. Unplaced budget never leaves the wallet.
 * Pass `position` (owner, id, account) so entry floors use the owner's existing
 * entries; without it every entry is read as new, exact for a new position. */
export function previewFunding(r:SnapshotContext,p:{binPlacement?:BinPlacement;targets:TargetBin[];expectedActiveBinId:number;maxActiveBinSlippage:number;maximumBase:bigint;maximumQuote:bigint;position?:{owner:PublicKey;positionId:bigint;account:MarketAccount}}) {
 rejectLegacyLiquidityParameters(p);
 const market=decodeMarket(r.market);
 p={...p,targets:resolveDestinationBins({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,rows:p.targets},market.active,market.step)};
  if(p.targets.length===0||p.targets.length>2048)throw new Error("invalid funding bin count");
  encodeTargetBins(p.targets);
  const signed=(n:number)=>{if(!Number.isInteger(n)||n< -2147483648||n>2147483647)throw new Error("invalid bin ID");const b=Buffer.alloc(4);b.writeInt32LE(n);return b;};
  integer(p.maxActiveBinSlippage,0xffff_ffff);
  return decodeFundingPreview(Buffer.from(loadWasm().preview_funding(Buffer.concat([
    encodeContext(r),uint(BigInt(p.targets.length),4),...p.targets.map(x=>Buffer.concat([signed(x.id),uint(BigInt(x.weight),2)])),
    signed(p.expectedActiveBinId),uint(BigInt(p.maxActiveBinSlippage),4),uint(p.maximumBase,8),uint(p.maximumQuote,8),
    p.position?Buffer.concat([Buffer.from([1]),p.position.owner.toBuffer(),uint(p.position.positionId,8),accountBytes(p.position.account)]):Buffer.from([0]),
  ]))));
}

/** Full funded-page principal/index audit, valid during global/market pauses.
 * Pool principal includes every position's principal credit, so supply every
 * position of this market that holds principal credit: bins plus their credit
 * must equal pool principal exactly, and an omitted one fails the audit. */
export function auditSnapshot(r:SnapshotContext,creditPositions:MarketAccount[]=[]){
 if(creditPositions.length>4096)throw new Error('Too many credit positions');
 const input=Buffer.concat([encodeContext(r),uint(BigInt(creditPositions.length),4),...creditPositions.map(accountBytes)]);
 if(input.length>1000000)throw new Error('Audit snapshot too large');
 const d=Buffer.from(loadWasm().audit_snapshot(input));
 if(d.length!==52)throw new Error('Invalid Magpi audit response');
 return {principalBase:d.readBigUInt64LE(0),principalQuote:d.readBigUInt64LE(8),lpFeeBase:d.readBigUInt64LE(16),lpFeeQuote:d.readBigUInt64LE(24),protocolBase:d.readBigUInt64LE(32),protocolQuote:d.readBigUInt64LE(40),fundedBins:d.readUInt32LE(48)};
}

/** Decode one canonical Magpi instruction for inspection and native-wire parity.
 * This never grants signer authorization or substitutes for account authentication. */
export function decodeInstruction(data:Buffer){
 const definition=MAGPI_IDL.instructions.find(i=>Buffer.from(i.discriminator).equals(data.subarray(0,8)));
 if(!definition)throw new Error('Unknown Magpi instruction discriminator');let offset=8;
 const take=(n:number)=>{if(n<0||offset+n>data.length)throw new Error('Truncated Magpi instruction');const d=data.subarray(offset,offset+n);offset+=n;return d;};
 const decode=(type:WireType):unknown=>{
  if(type==='bytes'){const n=take(4).readUInt32LE();if(n>16384)throw new Error('Magpi byte vector too large');return Buffer.from(take(n));}
  if(typeof type==='string'){
   if(type==='pubkey')return new PublicKey(take(32));
   if(type==='bool'){const n=take(1)[0];if(n>1)throw new Error('Invalid Magpi boolean');return n===1;}
   const m=/^([ui])(8|16|32|64|128)$/.exec(type);if(!m)throw new Error('Unknown market wire type');
   const bits=Number(m[2]),d=take(bits/8);let n=0n;for(let i=d.length-1;i>=0;i--)n=n*256n+BigInt(d[i]);if(m[1]==='i'&&n>=(1n<<BigInt(bits-1)))n-=1n<<BigInt(bits);return n;
  }
  if('option' in type){const tag=take(1)[0];if(tag>1)throw new Error('Invalid Magpi option');return tag===0?null:decode(type.option);}
  if('defined' in type){const d=MAGPI_IDL.types.find(t=>t.name===type.defined.name);if(!d)throw new Error('Unknown market struct');if('variants' in d.type){const v=d.type.variants[take(1)[0]];if(!v)throw new Error('Invalid Magpi enum variant');return v.name;}return Object.fromEntries(d.type.fields.map(f=>[f.name,decode(f.type as WireType)]));}
  const n='vec' in type?take(4).readUInt32LE():type.array[1];if(n>(('vec' in type?type.vec:type.array[0])==='u8'?71683:2048))throw new Error('Magpi vector too large');return Array.from({length:n},()=>decode('vec' in type?type.vec:type.array[0]));
 };
 const args=Object.fromEntries(definition.args.map(a=>[a.name,decode(a.type as WireType)]));if(offset!==data.length)throw new Error('Trailing Magpi instruction bytes');return {name:definition.name,args};
}

/** Own-capital monitoring proof; never required to authorize an individual exit.
 * This is an EXCLUSIVE-owner audit: it virtually exits the supplied positions and
 * requires every bin to end empty and the pool's principal and LP-fee totals to
 * be matched exactly. So `positions` must be every position of this owner in
 * the pool, and the owner must be the pool's only LP. Supply all funded pages.
 * Omitting a position, or another LP's liquidity in the pool, fails. For
 * per-position or shared-pool valuation use previewSelectedOwner. */
export function auditOwner(r:SnapshotContext,owner:PublicKey,positions:{id:bigint;account:MarketAccount}[]){
 if(positions.length>16||new Set(positions.map(p=>p.id.toString())).size!==positions.length)throw new Error('Invalid approved positions');
 const input=Buffer.concat([encodeContext(r),owner.toBuffer(),uint(BigInt(positions.length),4),
  ...positions.flatMap(p=>[uint(p.id,8),accountBytes(p.account)])]);
 if(input.length>1000000)throw new Error('Owner snapshot too large');
 let raw:Uint8Array;
 try{raw=loadWasm().audit_owner(input);}
 catch(cause){
  // The WASM rejects with a bare string; name the usual cause.
  if(cause==='Invalid'||(cause as Error)?.message==='Invalid')throw new Error('auditOwner requires every position of this owner in the pool, and the owner must be its only LP (exclusive-owner audit); for one position or a shared pool use previewSelectedOwner. A malformed account or incomplete page set fails the same way.',{cause});
  throw cause;
 }
 const out=Buffer.from(raw);if(out.length!==16)throw new Error('Invalid owner audit');
 return {base:out.readBigUInt64LE(0),quote:out.readBigUInt64LE(8)};
}

/** Mark policy binds feed-to-mint mapping explicitly; never assumes a stablecoin peg. */
export function observePythMark(parameters:Buffer,accounts:MarketAccount[],slot:bigint,timestamp:bigint){
 if(parameters.length!==246||accounts.length!==4||timestamp<0n||timestamp>=(1n<<63n))throw new Error('Invalid Pyth mark request');
 const time=Buffer.alloc(8);time.writeBigInt64LE(timestamp);
 const out=Buffer.from(loadWasm().audit_pyth_mark(Buffer.concat([uint(246n,4),parameters,
  uint(4n,4),...accounts.map(accountBytes),uint(slot,8),time])));
 if(out.length!==18)throw new Error('Invalid Pyth mark result');
 return {priceQ64:out.readBigUInt64LE(0)+(out.readBigUInt64LE(8)<<64n),confidenceScoreBps:out.readUInt16LE(16),uncertaintyBps:10000-out.readUInt16LE(16)};
}

/** Read-only virtual exit of selected positions. Shared bins and omitted owner
 * positions are permitted. Supply complete market pages for backing validation.
 * Principal includes each selected position's principal credit; other owners'
 * credit is not needed. This is not total owner NAV or an exit gate. Whole fees/fractions remain
 * separate from principal; fractions stay with each position.
 * No source health is needed.
 */
export function previewSelectedOwner(r:SnapshotContext,owner:PublicKey,positions:{id:bigint;account:MarketAccount}[]){
 if(positions.length>16||new Set(positions.map(p=>p.id.toString())).size!==positions.length)throw new Error('Invalid selected positions');
 const input=Buffer.concat([encodeContext(r),owner.toBuffer(),uint(BigInt(positions.length),4),
  ...positions.flatMap(p=>[uint(p.id,8),accountBytes(p.account)])]);
 if(input.length>1000000)throw new Error('Owner snapshot too large');
 const out=Buffer.from(loadWasm().preview_owner(input));if(out.length!==64)throw new Error('Invalid owner accounting preview');
 const u128=(offset:number)=>out.readBigUInt64LE(offset)+(out.readBigUInt64LE(offset+8)<<64n);
 return {principalBase:out.readBigUInt64LE(0),principalQuote:out.readBigUInt64LE(8),feeBaseWhole:out.readBigUInt64LE(16),feeQuoteWhole:out.readBigUInt64LE(24),feeBaseFractionQ128:u128(32),feeQuoteFractionQ128:u128(48)};
}

/** Drift is measured in bins. `sources` may be empty when principal credit is
 * drawn instead; `targets` may be empty to park everything as principal credit.
 * Credit draws default to zero; `ALL` draws the whole balance.
 * Redeployed minima count atoms placed in bins, including opted-in compounded fees. */
export type MoveSync={targetActiveBinId:number};
export type MovePreviewRequest={sync?:MoveSync;binPlacement?:BinPlacement;positionId:bigint;expectedActiveBinId:number;maxActiveBinSlippage:number;
 sources:MoveSourceBin[];principalCreditBase?:bigint;principalCreditQuote?:bigint;targets:TargetBin[];
 compoundFees:boolean;minBaseRedeployed:bigint;minQuoteRedeployed:bigint};
/** Refresh destinations and reference together; source IDs, credit draws and
 * minima remain fixed. Recompute page preparation with
 * placementPageIds/planPlacementPages before signing. */
export function refreshMoveRequest(p:MovePreviewRequest,observedActiveBinId:number,binStepBps:number):MovePreviewRequest{
 rejectLegacyLiquidityParameters(p);
 if(p.sync)throw Error('Explicit sync plans must be rebuilt; refresh cannot change signed sync intent');
 if(!p.targets.length){
  if(placementMode(p.binPlacement)!=='FollowActiveBin')throw Error('Absolute plans cannot be refreshed: build a new plan against the observed active bin instead of moving the slippage reference');
  priceQ64(observedActiveBinId,binStepBps);return {...p,expectedActiveBinId:observedActiveBinId};
 }
 const plan=refreshDestinationPlan({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.maxActiveBinSlippage,rows:p.targets},observedActiveBinId,binStepBps);
 return {...p,expectedActiveBinId:plan.expectedActiveBinId,targets:plan.rows};
}
/** Passive movement on authenticated supplied pages: source burns, principal
 * credit draws, optional fee compounding, allocation by weight around the live
 * active bin, and parking of whatever no target can take (compounded fees
 * return to fee credit first). A move never transfers tokens. Scratch account
 * bytes support parity/local planning; fresh state and native signer/launch
 * checks remain required. This never converts the asset mix: route an external
 * swap and re-plan funding when the target requires conversion. */
export function previewMove(r:SnapshotContext,owner:PublicKey,position:MarketAccount,p:MovePreviewRequest){
 rejectLegacyLiquidityParameters(p);
 const market=decodeMarket(r.market);
 if(Math.abs(market.active-p.expectedActiveBinId)>p.maxActiveBinSlippage)throw Error('Active bin exceeds caller slippage');
 if(p.sync){
  if(!market.swapsEnabled||market.active!==p.expectedActiveBinId)throw Error('Sync guard rejected');
  priceQ64(p.sync.targetActiveBinId,market.step);
 }
 const placementActive=p.sync?.targetActiveBinId??market.active;
 if(p.targets.length)p={...p,targets:resolveDestinationBins({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:p.sync?Math.abs(placementActive-p.expectedActiveBinId):p.maxActiveBinSlippage,rows:p.targets},placementActive,market.step)};
 const creditBase=p.principalCreditBase??0n,creditQuote=p.principalCreditQuote??0n;
 if(typeof p.compoundFees!=='boolean'||p.targets.length>2048||p.sources.length>2048||(!p.sources.length&&creditBase===0n&&creditQuote===0n))throw Error('Invalid movement request');
 if(p.sources.length)encodeMoveSources(p.sources);
 if(p.targets.length)encodeTargetBins(p.targets);
 const signed=(n:number)=>{if(!Number.isInteger(n)||n< -2147483648||n>2147483647)throw Error('Invalid fixed ID');const b=Buffer.alloc(4);b.writeInt32LE(n);return b;};
 integer(p.maxActiveBinSlippage,0xffff_ffff);
 const input=Buffer.concat([encodeContext(r),owner.toBuffer(),accountBytes(position),
  uint(p.positionId,8),signed(p.expectedActiveBinId),uint(BigInt(p.maxActiveBinSlippage),4),
  uint(BigInt(p.sources.length),4),...p.sources.flatMap(s=>[signed(s.id),uint(BigInt(s.fractionPpm),4)]),
  uint(creditBase,8),uint(creditQuote,8),
  uint(BigInt(p.targets.length),4),...p.targets.flatMap(t=>[signed(t.id),uint(BigInt(t.weight),2)]),
  Buffer.from([Number(p.compoundFees)]),uint(p.minBaseRedeployed,8),uint(p.minQuoteRedeployed,8),
  p.sync?Buffer.concat([Buffer.from([1]),signed(p.sync.targetActiveBinId)]):Buffer.from([0])]);
 if(input.length>1000000)throw Error('Movement snapshot too large');
 const out=Buffer.from(loadWasm().preview_move(input));let offset=0;
 const u=(bytes:number)=>{if(offset+bytes>out.length)throw Error('Truncated move preview');let n=0n;for(let i=0;i<bytes;i++)n|=BigInt(out[offset++])<<BigInt(8*i);return n;};
 const result={baseWithdrawn:u(8),quoteWithdrawn:u(8),baseDrawn:u(8),quoteDrawn:u(8),baseMoved:u(8),quoteMoved:u(8),baseParked:u(8),quoteParked:u(8),
  baseFeesCompounded:u(8),quoteFeesCompounded:u(8),positionFeeBaseWhole:u(8),positionFeeQuoteWhole:u(8),positionFeeBaseFractionQ128:u(16),positionFeeQuoteFractionQ128:u(16),
  positionPrincipalCreditBaseAfter:u(8),positionPrincipalCreditQuoteAfter:u(8),
  marketPrincipalBaseAfter:u(8),marketPrincipalQuoteAfter:u(8),marketFeeBaseAfter:u(8),marketFeeQuoteAfter:u(8),fundedBinDelta:BigInt.asIntN(64,u(8))};
 const data=()=>{const size=Number(u(4));if(size>1000000||offset+size>out.length)throw Error('Invalid scratch account');const b=Buffer.from(out.subarray(offset,offset+size));offset+=size;return b;};
 const positionAfter=data(),count=Number(u(4));if(count>1000)throw Error('Invalid scratch page count');
 const pagesAfter=Array.from({length:count},()=>({id:Number(BigInt.asIntN(16,u(2))),data:data()}));
 const activeAfter=Number(BigInt.asIntN(32,u(4)));
 if(offset!==out.length)throw Error('Trailing move preview bytes');
 return {...result,positionAfter,pagesAfter,activeAfter};
}

/** Actual wallet receipt for one outgoing transfer of each asset. Account for
 * separate withdrawal/claim instructions separately: rounding applies per transfer.
 * Gross principal ownership and fractional credits remain in vault units. */
export function previewTransfer(r:SnapshotContext,grossBase:bigint,grossQuote:bigint) {
 const data=Buffer.concat([encodeContext(r),uint(grossBase,8),uint(grossQuote,8)]);
 const out=Buffer.from(loadWasm().preview_transfer(data));
 if(out.length!==16)throw Error('Invalid transfer receipt');
 const netBase=out.readBigUInt64LE(0),netQuote=out.readBigUInt64LE(8);
 return {grossBase,grossQuote,netBase,netQuote,withheldBase:grossBase-netBase,withheldQuote:grossQuote-netQuote};
}

/** Shared native token allowlist and required vault extension allocation. */
export function inspectMint(a:MarketAccount,epoch:bigint){
 const out=Buffer.from(loadWasm().inspect_mint(Buffer.concat([accountBytes(a),uint(epoch,8)])));
 if(out.length!==5)throw Error('Invalid mint inspection');return {decimals:out[0],vaultBytes:out.readUInt32LE(1)};
}
export function inspectToken(a:MarketAccount,mint:PublicKey,authority:PublicKey){
 const out=Buffer.from(loadWasm().inspect_token(Buffer.concat([accountBytes(a),mint.toBuffer(),authority.toBuffer()])));
 if(out.length!==8)throw Error('Invalid token inspection');return out.readBigUInt64LE(0);
}
/** Anchor Adaptive defaults. Rates are parts per billion; edge is basis points. */
export const ANCHOR_ADAPTIVE_DEFAULTS=Object.freeze({minFeeRatePpb:1_000_000,
 feePolicy:Object.freeze({kind:'anchorAdaptive' as const,maxFeeRatePpb:990_000_000,edgeBps:1})});
/** Lowest scheduled anchor fee and creation edge ceiling. No flow-budget cap is applied. */
export function anchorCreationLimits(r:SnapshotContext,revision:bigint,epoch:bigint){
 const out=Buffer.from(loadWasm().anchor_creation_limits(Buffer.concat([encodeContext(r),uint(revision,8),uint(epoch,8)])));
 if(out.length!==4)throw Error('Invalid anchor creation limits');
 return {lowestFeeBps:out.readUInt16LE(0),maximumEdgeBps:out.readUInt16LE(2),warnings:[] as {code:string;message:string}[]};
}
/** Read-only source diagnostics before a market has liquidity: the client
 * half-fee edge guard. `anchor` is the pair's 8-account swap context; before
 * the pair's first market admits its anchor (an empty anchor PDA), it is
 * followed by the launch witnesses, exactly as native admission takes them. */
export function anchorAdmissionLimits(anchor:MarketAccount[],base:PublicKey,quote:PublicKey,timestamp:bigint,revision:bigint,epoch:bigint){
 if(anchor.length<8||anchor.length>10)throw Error('Complete anchor context required');
 const time=Buffer.alloc(8);time.writeBigInt64LE(timestamp);
 const out=Buffer.from(loadWasm().anchor_admission_limits(Buffer.concat([
  uint(BigInt(anchor.length),4),...anchor.map(accountBytes),base.toBuffer(),quote.toBuffer(),time,uint(revision,8),uint(epoch,8)
 ])));
 if(out.length!==4)throw Error('Invalid anchor admission limits');
 return {lowestFeeBps:out.readUInt16LE(0),maximumEdgeBps:out.readUInt16LE(2),warnings:[] as {code:string;message:string}[]};
}
export function auditAnchor(r:SnapshotContext,revision:bigint,epoch:bigint){
 loadWasm().audit_anchor(Buffer.concat([encodeContext(r),uint(revision,8),uint(epoch,8)]));
}

/** Page envelope for a move: destinations (plus signed drift under
 * FollowActiveBin) and fixed sources; a park has only source pages. */
export function movePageIds(p:{sync?:MoveSync;market?:MarketAccount;binPlacement?:BinPlacement;expectedActiveBinId:number;maxActiveBinSlippage:number;binStepBps:number;sources:readonly {id:number}[];targets:readonly {id:number}[]}):number[]{
 if(p.sync){
  if(!p.market)throw Error('Sync page planning requires the authenticated market snapshot');
  const market=decodeMarket(p.market);
  if(market.active!==p.expectedActiveBinId||market.step!==p.binStepBps)throw Error('Sync snapshot guard changed');
  priceQ64(p.sync.targetActiveBinId,market.step);
  const rows=p.targets.length?resolveDestinationBins({binPlacement:placementMode(p.binPlacement),expectedActiveBinId:p.expectedActiveBinId,maxActiveBinSlippage:Math.abs(p.sync.targetActiveBinId-p.expectedActiveBinId),rows:[...p.targets]},p.sync.targetActiveBinId,market.step):[];
  for(const source of p.sources)if(!Number.isSafeInteger(source.id)||Math.abs(source.id)>=524288)throw Error('Bin outside supported grid');
  const pages=new Set([...p.sources,...rows].map(t=>Math.floor(t.id/256)));
  if(p.sync.targetActiveBinId!==market.active){
   const directory=p.market.data.subarray(p.market.data.length-1040);
   const low=Math.floor(Math.min(market.active,p.sync.targetActiveBinId)/256),high=Math.floor(Math.max(market.active,p.sync.targetActiveBinId)/256);
   for(let page=low;page<=high;page++){
    const index=page+2048,word=Math.floor(index/64),bit=1n<<BigInt(index%64);
    if(((directory.readBigUInt64LE(word*8)|directory.readBigUInt64LE(520+word*8))&bit)!==0n)pages.add(page);
   }
  }
  if(pages.size>255)throw Error('Native move exceeds 255 pages');
  return [...pages].sort((a,b)=>a-b);
 }
 if(p.targets.length)return placementPageIds({...p,targetBinIds:p.targets.map(t=>t.id),sourceBinIds:p.sources.map(s=>s.id)});
 const pages=new Set<number>();
 for(const s of p.sources){if(!Number.isSafeInteger(s.id)||Math.abs(s.id)>=524288)throw Error('Bin outside supported grid');pages.add(Math.floor(s.id/256));}
 return [...pages].sort((a,b)=>a-b);
}

/** Build one passive reshape from the same authenticated state used for its
 * preview. Submitted IDs and limits stay verbatim in the wire; FollowActiveBin
 * resolves destination IDs only in the snapshot preview. No conversion,
 * claim, wallet funding or external anchor instruction is inserted. The caller
 * must include any storage growth in the complete transaction and verify fit.
 * Signer/keeper authorization is still enforced by the receiving programs.
 * A move never transfers tokens: the accounts are owner, pool, position and the
 * pages only (no vaults, wallets, mints, token programs or hook sections).
 * Leftover principal stays in the position as principal credit; withdraw it
 * with remove_liquidity's credit draw when a wallet refund is wanted.
 * To construct without snapshot reads, use buildMagpiInstruction directly. */
export function moveFromSnapshot(r:SnapshotContext,owner:PublicKey,position:MarketAccount,p:MovePreviewRequest){
 // previewMove and buildMoveLiquidityInstruction both reject legacy parameters.
 const market=decodeMarket(r.market),required=movePageIds({...p,binStepBps:market.step,market:r.market});
 if(required.some(id=>!r.pages.some(a=>a.key.equals(pageAddress(r.market.key,id)))))throw Error('Incomplete destination page envelope');
 const preview=previewMove(r,owner,position,p);
 return {instruction:buildMoveLiquidityInstruction(r.market.key,owner,position.key,p,r.pages.map(a=>a.key)),preview};
}
/** The move_liquidity wire for explicit page keys (ascending page order), with
 * no snapshot read or preview. moveFromSnapshot uses exactly this encoding. */
export function buildMoveLiquidityInstruction(pool:PublicKey,owner:PublicKey,position:PublicKey,p:MovePreviewRequest,pages:PublicKey[]){
 rejectLegacyLiquidityParameters(p);
 return buildMagpiInstruction('move_liquidity',{
  owner,pool,position,
 },{args:{sync:p.sync?{target_active_bin_id:p.sync.targetActiveBinId}:null,bin_placement:placementMode(p.binPlacement),expected_active_bin_id:p.expectedActiveBinId,max_active_bin_slippage:p.maxActiveBinSlippage,
  source_bins:p.sources.length?encodeMoveSources(p.sources):Buffer.alloc(0),
  principal_credit_base:p.principalCreditBase??0n,principal_credit_quote:p.principalCreditQuote??0n,
  target_bins:p.targets.length?encodeTargetBins(p.targets):Buffer.alloc(0),
  compound_fees:p.compoundFees,min_base_redeployed:p.minBaseRedeployed,min_quote_redeployed:p.minQuoteRedeployed,
 }},pages.map(pubkey=>({pubkey,isSigner:false,isWritable:true})));
}

/** Untested pair classes are neutral unless the creator explicitly opts in.
 * Low-step presets are ranges, not a per-step mapping:
 * supply the captured preset for steps other than the confirmed 20/25 bp rows. */
export function regimeAdaptivePolicy(local:RegimeVolatilityConfig,opts:{pairClass?:'launch'|'untested';optIn?:boolean}={}):RegimeAdaptivePolicy {
 const enabled=opts.pairClass==='launch'||opts.optIn===true;
 const p:RegimeAdaptivePolicy={...local,kind:'regimeAdaptive',directionSameBps:enabled?15000:10000};
 encodePolicy(p,0);return p;
}
export function regimeAdaptivePreset(step:number,opts:{pairClass?:'launch'|'untested';optIn?:boolean;capturedPreset?:RegimeVolatilityConfig}={}):RegimeAdaptivePolicy {
 integer(step,500);let local=opts.capturedPreset;
 if(!local){
  if(step===20||step===25)local={maxFeeRatePpb:100000000,filterSeconds:30,decaySeconds:600,reductionBps:5000,control:15000,maximumAccumulator:350000};
  else if(step===50)local={maxFeeRatePpb:100000000,filterSeconds:120,decaySeconds:1200,reductionBps:5000,control:10000,maximumAccumulator:250000};
  else if(step>=80&&step<=400)local={maxFeeRatePpb:100000000,filterSeconds:300,decaySeconds:1200,reductionBps:5000,control:7500,maximumAccumulator:150000};
  else throw Error('This bin step requires an explicit captured volatility preset');
 }
 if(step===0)throw Error('Invalid bin step');return regimeAdaptivePolicy(local,opts);
}

/** Exact selected bins; empty IDs claim already checkpointed position credit. */
export function encodeBinIds(ids: readonly number[]): Buffer {
 if(!Array.isArray(ids)||ids.length>2048)throw new Error("invalid claim bin count");
 ids.forEach((id,i)=>{if(!Number.isInteger(id)||id< -2147483648||id>2147483647||(i>0&&id<=ids[i-1]))throw new Error("invalid claim IDs");});
 if(ids.length===0)return Buffer.alloc(0);
 if(ids.length===1){const out=Buffer.alloc(4);out.writeInt32LE(ids[0]);return out;}
 const stride=ids.length>1?ids[1]-ids[0]:0;
 const regular=ids.length>1&&ids.slice(1).every((id,i)=>id-ids[i]===stride);
 const out:number[]=[Number(regular),ids.length&255,ids.length>>8];
 if(ids.length){const first=Buffer.alloc(4);first.writeInt32LE(ids[0]);out.push(...first);}
 for(let i=1;i<ids.length;i++)if(!regular||i===1){let n=BigInt(ids[i])-BigInt(ids[i-1]);do{const byte=Number(n&127n);n>>=7n;out.push(byte|(n===0n?0:128));}while(n!==0n);}
 return Buffer.from(out);
}

/** Decode compact claims for inspection; rejects noncanonical varints and invalid selections. */
export function decodeBinIds(data: Buffer): number[] {
 if(data.length===0)return [];
 if(data.length===4)return [data.readInt32LE(0)];
 if(data.length<8||data.length>10242||data[0]>1)throw Error('Invalid claim encoding');
 const count=data.readUInt16LE(1),tag=data[0];
 if(count<2||count>2048||(tag===1&&count<2))throw Error('Invalid claim count');
 let offset=7,id=data.readInt32LE(3);const ids=[id];
 const take=()=>{let n=0;for(let i=0;i<5;i++){if(offset===data.length)throw Error('Truncated claim delta');const b=data[offset++];n+=(b&127)*2**(7*i);if(!(b&128)){if((i>0&&b===0)||n===0||n>4294967295)throw Error('Invalid claim delta');return n;}}throw Error('Invalid claim delta');};
 const stride=tag===1?take():0;
 for(let i=1;i<count;i++){id+=tag===1?stride:take();if(id>2147483647)throw Error('Claim ID overflow');ids.push(id);}
 if(offset!==data.length)throw Error('Trailing claim bytes');return ids;
}

/** Native mint transport, badge requirement and epoch-correct net amount. */
export function inspectMintAdmission(a:MarketAccount,epoch:bigint,gross=0n){
 const out=Buffer.from(loadWasm().inspect_mint_admission(Buffer.concat([accountBytes(a),uint(epoch,8),uint(gross,8)])));
 if(out.length!==47||out[5]>1||out[14]>15)throw Error('Invalid mint admission receipt');
 return {decimals:out[0],vaultBytes:out.readUInt32LE(1),requiresBadge:out[5]===1,net:out.readBigUInt64LE(6),nonTransferable:Boolean(out[14]&1),paused:Boolean(out[14]&2),defaultFrozen:Boolean(out[14]&4),activeHook:Boolean(out[14]&8),hookProgram:out[14]&8?new PublicKey(out.subarray(15,47)):null};
}
/** Validate release creation terms using Rust; optional capital is vault-net. */
export function inspectCreationTerms(base:PublicKey,quote:PublicKey,step:number,minimum:number,policy:Policy,initial?:{activeId:number;baseNet:bigint;quoteNet:bigint}){
 const encoded=encodePolicy(policy,minimum),initialBytes=Buffer.alloc(initial?5:1);
 if(initial){initialBytes[0]=1;if(!Number.isInteger(initial.activeId)||Math.abs(initial.activeId)>=524288)throw Error('Invalid initial active bin');initialBytes.writeInt32LE(initial.activeId,1);}
 const out=Buffer.from(loadWasm().inspect_creation_terms(Buffer.concat([base.toBuffer(),quote.toBuffer(),uint(BigInt(step),2),uint(BigInt(minimum),4),uint(BigInt(encoded.length),4),encoded,initialBytes,...(initial?[uint(initial.baseNet,8),uint(initial.quoteNet,8)]:[])])));
 if(![1,33].includes(out.length)||out[0]!==Number(Boolean(initial)))throw Error('Invalid creation receipt');
 const u128=(at:number)=>out.readBigUInt64LE(at)+(out.readBigUInt64LE(at+8)<<64n);
 return {initial:initial?{priceQ64:u128(1),capitalQuoteAtoms:u128(17)}:undefined};
}

/** Exact gross CPI amounts for hook resolution; gross output must not be inferred
 * by inverting net output because tax rounding can have multiple preimages. */
export function quoteTransport(r:QuoteRequest){
 rejectLegacyParameterNames(r,["minimumOutput"]);
 if(typeof r.buyBase!=='boolean'||r.input<=0n)throw Error('Invalid market swap');
 const out=Buffer.from(loadWasm().quote_transport(Buffer.concat([
  encodeContext(r),Buffer.from([Number(r.buyBase)]),uint(r.input,8),uint(r.minAmountOut,8)])));
 if(out.length!==24)throw Error('Invalid transport quote');
 return {grossInput:out.readBigUInt64LE(0),grossOutput:out.readBigUInt64LE(8),netOutput:out.readBigUInt64LE(16)};
}

export function inspectHookMetadata(data:Buffer):number {
 if(data.length>1_000_000)throw Error('Hook metadata too large');
 return loadWasm().inspect_hook_metadata(data);
}
export function resolveHookMeta(p:{metadata:Buffer;index:number;program:PublicKey;amount:bigint;previous:MarketAccount[]}){
 const out=Buffer.from(loadWasm().resolve_hook_meta(Buffer.concat([
  uint(BigInt(p.metadata.length),4),p.metadata,uint(BigInt(p.index),4),p.program.toBuffer(),uint(p.amount,8),
  uint(BigInt(p.previous.length),4),...p.previous.map(accountBytes)])));
 if(out.length!==34||out[32]>1||out[33]>1)throw Error('Invalid hook resolution');
 return {pubkey:new PublicKey(out.subarray(0,32)),isSigner:out[32]===1,isWritable:out[33]===1};
}

/** Update selected pool flags; omitted flags retain their live values. */
export function setPoolStatus(authority:PublicKey,market:PublicKey,patch:{swaps?:boolean;deposits?:boolean}) {
 if(arguments.length!==3||!patch||Object.keys(patch).some(k=>k!=='swaps'&&k!=='deposits')||[patch.swaps,patch.deposits].some(v=>v!==undefined&&typeof v!=='boolean'))throw Error('Pool status requires optional boolean flags');
 return buildMagpiInstruction('set_pool_status',{upgrade_authority:authority,program_data:programDataAddress(),pool:market},{swap_enabled:patch.swaps??null,deposit_enabled:patch.deposits??null});
}

export type {AddLiquidityParams,MoveLiquidityParams,CompoundFeesParams,InitializePoolParams,SwapParams} from "./instruction-params.js";
