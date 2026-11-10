// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import { PublicKey } from '@solana/web3.js';
import type {RentAccount} from './rent.js';
const MAGPI=new PublicKey('7gEoq4YMZyJiyiJ7fN72h7zSpmRNMGsQWFg2vVsAvt52');
const atom=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
/** Validate identity and the complete occupied/free slot partition for planning.
 * This does not value reserves or certify executable liquidity. Native CPI and
 * funding revalidate state; fetch coherent snapshots and simulate before signing. */
export function inspectPageAllocation(a:RentAccount,market:PublicKey,page:number,step:number){
 const d=a.data,[key,bump]=PublicKey.findProgramAddressSync([Buffer.from('magpi-page-v1'),market.toBuffer(),Buffer.from([page&255,(page>>8)&255])],MAGPI);
 if(!Number.isInteger(page)||page< -2048||page>2047||!a.key.equals(key)||!a.owner.equals(MAGPI)||a.executable||!atom(a.lamports)||d.length<373||d.subarray(0,8).toString()!=='MGPIPG01'||!d.subarray(8,40).equals(market.toBuffer())||d.readInt16LE(40)!==page||d.readUInt16LE(42)!==step||d[50]!==bump||d[52]>1||(!d[52]&&d[51]!==0))throw Error('Invalid shared page identity');
 const capacity=d.readUInt16LE(44),allocated=d.readUInt16LE(46);
 if(capacity>256||allocated>capacity||d.length!==373+138*capacity||(d[52]&&capacity!==256))throw Error('Invalid shared page capacity');
 const seen=new Set<number>(),ids:number[]=[];
 for(let offset=0;offset<256;offset++){
  const slot=d[53+offset]||(d[52]&&d[51]===offset?256:0);
  if(!slot)continue;
  const start=373+138*(slot-1);
  if(slot>capacity||seen.has(slot)||d[start+136]!==offset||d[start+137]!==1)throw Error('Invalid occupied page slots');
  seen.add(slot);ids.push(page*256+offset);
 }
 if(ids.length!==allocated)throw Error('Invalid allocated page count');
 let free=d.readUInt16LE(48);
 while(free){
  if(free>capacity||seen.has(free))throw Error('Invalid page free list');
  seen.add(free);const start=373+138*(free-1);
  if(d.subarray(start+2,start+138).some(n=>n!==0))throw Error('Dirty free page slot');
  free=d.readUInt16LE(start);
 }
 if(seen.size!==capacity)throw Error('Missing page slots');
 return {capacity,allocated,ids};
}
