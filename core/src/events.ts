// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Settlement records: decode the program's event self-CPIs from transaction
 * metadata. One `LiquidityChanged` per add/remove/claim/compound/move and one
 * `Swapped` per swap; no event for instructions whose arguments and accounts
 * already carry every fact (open, close, grow, sync, treasury). */
import {PublicKey} from '@solana/web3.js';
import {MAGPI_IDL} from './idl.js';

/** Anchor event-CPI tag: the first eight bytes of every record instruction. */
export const EVENT_IX_TAG_HEX='e445a52e51cb9a1d';
export const EVENT_IX_TAG=Buffer.from(EVENT_IX_TAG_HEX,'hex');
export const EVENT_AUTHORITY=new PublicKey('5xfLiJQZR9ZCM9T6FaZAwHUkbFj2Tgq3YZkbco45vhrq');
export type SettlementKind='add'|'remove'|'claim'|'compound'|'move';
const KINDS:SettlementKind[]=['add','remove','claim','compound','move'];
export type LiquidityChanged={
 type:'LiquidityChanged';kind:SettlementKind;pool:PublicKey;position:PublicKey;owner:PublicKey;activeBin:number;
 placed:[bigint,bigint];released:[bigint,bigint];compounded:[bigint,bigint];feesSettled:[bigint,bigint];claimed:[bigint,bigint];principalCreditDelta:[bigint,bigint];walletDebited:[bigint,bigint];walletCredited:[bigint,bigint];
};
export type Swapped={
 type:'Swapped';pool:PublicKey;trader:PublicKey;buyBase:boolean;amountIn:bigint;amountOut:bigint;lpFee:bigint;protocolFee:bigint;activeBefore:number;activeAfter:number;fallback:boolean;
};
export type MagpiEvent=LiquidityChanged|Swapped;
const discriminators:Record<string,string>=Object.fromEntries(((MAGPI_IDL as unknown as {events?:readonly {name:string;discriminator:readonly number[]}[]}).events??[]).map(e=>[e.name,Buffer.from(e.discriminator).toString('hex')]));
class Cursor {
 at=0;constructor(readonly b:Buffer){}
 u8(){return this.b.readUInt8(this.at++);}
 i32(){const v=this.b.readInt32LE(this.at);this.at+=4;return v;}
 u64(){const v=this.b.readBigUInt64LE(this.at);this.at+=8;return v;}
 i128(){const lo=this.b.readBigUInt64LE(this.at);const hi=this.b.readBigInt64LE(this.at+8);this.at+=16;return (hi<<64n)|lo;}
 key(){const k=new PublicKey(this.b.subarray(this.at,this.at+32));this.at+=32;return k;}
 pair<T>(f:()=>T):[T,T]{return [f(),f()];}
}
/** Decode one record instruction's data (tag, discriminator, body); null when it is not a record. */
export function decodeMagpiEvent(data:Buffer|Uint8Array):MagpiEvent|null {
 const b=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
 if(b.length<16||b.subarray(0,8).toString('hex')!==EVENT_IX_TAG_HEX)return null;
 const disc=b.subarray(8,16).toString('hex');const c=new Cursor(b);c.at=16;
 if(disc===discriminators.LiquidityChanged){
  if(b.length!==261)throw new Error('LiquidityChanged length mismatch');
  const kind=KINDS[c.u8()];if(!kind)throw new Error('unknown settlement kind');
  const e:LiquidityChanged={type:'LiquidityChanged',kind,pool:c.key(),position:c.key(),owner:c.key(),activeBin:c.i32(),
   placed:c.pair(()=>c.u64()),released:c.pair(()=>c.u64()),compounded:c.pair(()=>c.u64()),feesSettled:c.pair(()=>c.u64()),claimed:c.pair(()=>c.u64()),principalCreditDelta:c.pair(()=>c.i128()),walletDebited:c.pair(()=>c.u64()),walletCredited:c.pair(()=>c.u64())};
  if(c.at!==b.length)throw new Error('LiquidityChanged length mismatch');
  return e;
 }
 if(disc===discriminators.Swapped){
  if(b.length!==122)throw new Error('Swapped length mismatch');
  const e:Swapped={type:'Swapped',pool:c.key(),trader:c.key(),buyBase:flag(c.u8()),amountIn:c.u64(),amountOut:c.u64(),lpFee:c.u64(),protocolFee:c.u64(),activeBefore:c.i32(),activeAfter:c.i32(),fallback:flag(c.u8())};
  if(c.at!==b.length)throw new Error('Swapped length mismatch');
  return e;
 }
 return null;
}
/** Minimal view of `getTransaction` / LaserStream metadata: message account keys
 * (static, then loaded writable, then loaded readonly) and inner instructions. */
export type RecordedTransaction={
 accountKeys:PublicKey[];
 innerInstructions:{index:number;instructions:{programIdIndex:number;accounts:number[];data:string|Uint8Array;stackHeight?:number|null}[]}[];
};
export type RecordedEvent={event:MagpiEvent;outerIndex:number;innerIndex:number;stackHeight:number|null};
/** Every record in a transaction, linked to the outer instruction index whose
 * group it sits in. A record emitted by a Magpi instruction that a wrapper
 * (e.g. a PDA-owner program) invoked by CPI appears at stack height 3 inside
 * the wrapper's group; its Magpi instruction is the nearest preceding inner
 * instruction at height 2 (token CPIs may sit between them). Only read records
 * from successful transactions: a failed transaction's metadata can still hold
 * records of instructions that executed before the failure. */
export function recordedMagpiEvents(tx:RecordedTransaction,decode:(s:string)=>Uint8Array=base58):RecordedEvent[] {
 const program=new PublicKey(MAGPI_IDL.address);const out:RecordedEvent[]=[];
 for(const group of tx.innerInstructions)group.instructions.forEach((ix,innerIndex)=>{
  const id=tx.accountKeys[ix.programIdIndex];
  if(!id||!id.equals(program))return;
  const data=typeof ix.data==='string'?decode(ix.data):ix.data;
  const event=decodeMagpiEvent(data);
  if(!event)return;
  if(ix.accounts.length!==1||!tx.accountKeys[ix.accounts[0]]?.equals(EVENT_AUTHORITY))throw new Error('record without the event authority');
  out.push({event,outerIndex:group.index,innerIndex,stackHeight:ix.stackHeight??null});
 });
 return out;
}
/** Conservation identities in pool-side atoms (gross of any Token-2022 transfer
 * tax). `inflow` is the vault's net change per asset, negative for payouts; the
 * wallet change is `walletCredited - walletDebited`, recorded separately after
 * transfer tax. Reconcile both identities against pre/post token balances. */
export function settlementIdentities(e:LiquidityChanged){
 const inflow=[0,1].map(i=>e.placed[i]-e.compounded[i]-e.released[i]+e.principalCreditDelta[i]-e.claimed[i]) as [bigint,bigint];
 const poolPrincipalDelta=[0,1].map(i=>e.placed[i]-e.released[i]+e.principalCreditDelta[i]) as [bigint,bigint];
 const feeCreditDelta=[0,1].map(i=>e.feesSettled[i]-e.compounded[i]-e.claimed[i]) as [bigint,bigint];
 const binPrincipalDelta=[0,1].map(i=>e.placed[i]-e.released[i]) as [bigint,bigint];
 return {inflow,feeCreditDelta,binPrincipalDelta,poolPrincipalDelta};
}
function flag(b:number){if(b>1)throw new Error('invalid boolean byte');return b===1;}
const ALPHABET='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(s:string):Uint8Array {
 let n=0n;for(const ch of s){const v=ALPHABET.indexOf(ch);if(v<0)throw new Error('invalid base58');n=n*58n+BigInt(v);}
 const bytes:number[]=[];while(n>0n){bytes.push(Number(n&255n));n>>=8n;}
 for(const ch of s){if(ch!=='1')break;bytes.push(0);}
 return Uint8Array.from(bytes.reverse());
}
