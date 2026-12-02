// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Fixed Magpi wire decoding for monitoring. All values are raw atoms. */
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import { PROGRAM_ID } from './index.js';
import { marketAccountSize, identityPreimage, positionAccountSize, positionAddress, vaultAddress, encodePolicy, type MarketAccount, type Policy } from './market.js';
export const TOKEN_2022_PROGRAM=new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const fail=()=>{throw new Error('Invalid market monitoring account');};
export function decodeMarket(a:MarketAccount){
 const d=a.data;if(!a.owner.equals(PROGRAM_ID)||d.length<1436||!d.subarray(0,8).equals(Buffer.from([207,39,184,167,121,63,220,220])))fail();
 let o=8;const key=()=>{if(o+32>d.length)fail();const k=new PublicKey(d.subarray(o,o+32));o+=32;return k;};
 const baseMint=key(),quoteMint=key(),baseVault=key(),quoteVault=key();
 const identity=d.subarray(o,o+32);o+=32;const step=d.readUInt16LE(o);o+=2;const minimum=d.readUInt32LE(o);o+=4;
 const n=d.readUInt32LE(o);o+=4;if(![8,26].includes(n)||d.length<388+n+1040)fail();
 const bytes=d.subarray(o,o+n);o+=n;let policy:Policy;
 if(bytes[0]!==3&&bytes[0]!==5)fail();
 if(bytes[0]===5&&bytes[1]===1&&n===26)policy={kind:'regimeAdaptive',maxFeeRatePpb:bytes.readUInt32LE(2),filterSeconds:bytes.readUInt32LE(6),decaySeconds:bytes.readUInt32LE(10),reductionBps:bytes.readUInt16LE(14),control:bytes.readUInt32LE(16),maximumAccumulator:bytes.readUInt32LE(20),directionSameBps:bytes.readUInt16LE(24)};
 else if(bytes[0]===3&&bytes[1]===1&&n===8)policy={kind:'anchorAdaptive',maxFeeRatePpb:bytes.readUInt32LE(2),edgeBps:bytes.readUInt16LE(6)};
 else return fail();
 if(!encodePolicy(policy,minimum).equals(bytes)||d.length!==marketAccountSize(policy,minimum))fail();
 const i32=()=>{const v=d.readInt32LE(o);o+=4;return v;},u32=()=>{const v=d.readUInt32LE(o);o+=4;return v;};
 const bool=()=>{const b=d[o++];if(b!==0&&b!==1)fail();return b===1;};
 const active=i32(),fundedBins=u32(),swapsEnabled=bool(),depositsEnabled=bool(),bump=d[o++],referenceId=i32(),volatilityReference=u32(),volatilityAccumulator=u32();
 const lastTimestamp=d.readBigInt64LE(o);o+=8;const volatilityInitialized=bool();
 const u64=()=>{const n=d.readBigUInt64LE(o);o+=8;return n;};
 const principalBase=u64(),principalQuote=u64(),protocolBase=u64(),protocolQuote=u64(),lpFeeBase=u64(),lpFeeQuote=u64(),baseProgram=key(),quoteProgram=key();
 // Admitted mint decimals, then a 64-byte reserve that must be zero.
 const baseDecimals=d[o++],quoteDecimals=d[o++];if(d.subarray(o,o+64).some(b=>b!==0))fail();o+=64;
 // Regime Adaptive tail: swap clock, then the once-per-epoch variable reference
 // (zero before initialization and on neutral markets).
 const lastSwapTimestamp=policy.kind==='regimeAdaptive'?d.readBigInt64LE(o):0n;if(policy.kind==='regimeAdaptive')o+=8;if(lastSwapTimestamp<0n)fail();
 const epochReference=policy.kind==='regimeAdaptive'?u32():0;if(policy.kind==='regimeAdaptive'&&(epochReference>policy.maximumAccumulator||((!volatilityInitialized||policy.directionSameBps===10000)&&epochReference!==0)))fail();
 const digest=createHash('sha256').update(identityPreimage(baseMint,quoteMint,step,minimum,policy)).digest();
 const [market,expectedBump]=PublicKey.findProgramAddressSync([Buffer.from('magpi-market-v1'),digest],PROGRAM_ID);
 if(o+1040!==d.length||Buffer.compare(baseMint.toBuffer(),quoteMint.toBuffer())>=0||!market.equals(a.key)||bump!==expectedBump||!identity.equals(digest)||!baseVault.equals(vaultAddress(market,baseMint))||!quoteVault.equals(vaultAddress(market,quoteMint))||Math.abs(active)>=524288||Math.abs(referenceId)>=524288||fundedBins>1048575)fail();
 return {key:a.key,baseMint,quoteMint,baseVault,quoteVault,step,minimum,policy,active,fundedBins,swapsEnabled,depositsEnabled,referenceId,volatilityReference,volatilityAccumulator,lastTimestamp,volatilityInitialized,lastSwapTimestamp,epochReference,principalBase,principalQuote,protocolBase,protocolQuote,lpFeeBase,lpFeeQuote,baseProgram,quoteProgram,baseDecimals,quoteDecimals};
}
/** Position account (`MGPIPS01`): 216-byte header including a 64-byte zero reserve then 92-byte entries. Fee
 * credit (whole atoms and Q128 fractions) and principal credit (principal not
 * in any bin, counted in the pool's principal liability) are owner balances.
 * Entries are stored unordered (append on insert, swap on delete); `rows` is
 * returned sorted by bin ID. Supply `market`/`owner`/`positionId` to
 * authenticate the address as native loading does. */
export function decodePosition(a:MarketAccount,expected?:{market:PublicKey;owner:PublicKey;positionId:bigint}){
 const d=a.data;
 if(!a.owner.equals(PROGRAM_ID)||d.length<216||!d.subarray(0,8).equals(Buffer.from('MGPIPS01'))||d.subarray(133,136).some(n=>n!==0)||d.subarray(152,216).some(n=>n!==0))fail();
 const owner=new PublicKey(d.subarray(8,40)),market=new PublicKey(d.subarray(40,72)),positionId=d.readBigUInt64LE(72);
 const count=d.readUInt16LE(80),capacity=d.readUInt16LE(82);
 if(capacity>2048||count>capacity||d.length!==positionAccountSize(capacity))fail();
 const u128=(o:number)=>d.readBigUInt64LE(o)+(d.readBigUInt64LE(o+8)<<64n);
 const [address,bump]=PublicKey.findProgramAddressSync([Buffer.from('magpi-position-v1'),market.toBuffer(),owner.toBuffer(),(()=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(positionId);return b;})()],PROGRAM_ID);
 if(!address.equals(a.key)||d[132]!==bump)fail();
 if(expected&&(!expected.market.equals(market)||!expected.owner.equals(owner)||expected.positionId!==positionId||!positionAddress(expected.market,expected.owner,expected.positionId).equals(a.key)))fail();
 const rows=Array.from({length:count},(_,i)=>{const o=216+92*i;const id=d.readInt32LE(o),shares=d.readBigUInt64LE(o+4);if(shares===0n||Math.abs(id)>=524288)fail();return {id,shares,entry:Buffer.from(d.subarray(o+12,o+92))};}).sort((x,y)=>x.id-y.id);
 if(new Set(rows.map(r=>r.id)).size!==rows.length)fail();
 return {key:a.key,owner,market,positionId,count,capacity,bump,
  feeCredit:{base:d.readBigUInt64LE(84),quote:d.readBigUInt64LE(92),baseFractionQ128:u128(100),quoteFractionQ128:u128(116)},
  principalCredit:{base:d.readBigUInt64LE(136),quote:d.readBigUInt64LE(144)},rows};
}
