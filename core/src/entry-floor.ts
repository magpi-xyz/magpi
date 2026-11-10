// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Entry floor of absolute position bins, as the program enforces it: every nonzero position bin keeps at least 2,000 shares or
 * the fresh shares of two expensive atoms at the bin's own price, whichever is
 * larger. Funding that would open a smaller position bin rejects (Dust); a burn that
 * would keep a smaller position bin rejects (Remainder); burning every share is never
 * checked. Previews run the native rule through WASM; these helpers let a
 * planner avoid the rejection before simulating. */
import {priceQ64} from './market.js';
const Q=1n<<64n,MIN_PRICE=1n<<32n,MAX_PRICE=1n<<96n;
export const ENTRY_FLOOR=2000n;
const ilog2=(n:bigint)=>n.toString(2).length-1;
/** Per-asset power-of-two share scale of a fresh bin at `priceQ64` (quote atoms per base atom, Q64). */
export function freshShareShifts(priceQ64:bigint):[number,number]{
 if(typeof priceQ64!=='bigint'||priceQ64<MIN_PRICE||priceQ64>MAX_PRICE)throw Error('Price outside the absolute domain');
 return priceQ64>=Q?[ilog2(priceQ64-1n)+2-64,1]:[1,65-ilog2(priceQ64)];
}
/** Smallest nonzero position bin at bin `id` on a `step` basis-point grid, in shares. */
export function entryFloor(id:number,step:number):bigint{
 const [base,quote]=freshShareShifts(priceQ64(id,step));
 const twoExpensiveAtoms=1n<<BigInt(Math.max(base,quote)+1);
 return twoExpensiveAtoms>ENTRY_FLOOR?twoExpensiveAtoms:ENTRY_FLOOR;
}
/** Native move sources burn `floor(shares * fractionPpm / 1e6)`. A fraction
 * whose remainder would fall between one share and the floor becomes a full
 * exit (1,000,000 ppm); any other fraction is returned unchanged, including a
 * zero burn, which native rejects as Invalid. */
export function sourceFractionKeepingFloor(p:{shares:bigint;fractionPpm:number;floor:bigint}):number{
 if(typeof p.shares!=='bigint'||p.shares<0n||p.shares>=(1n<<64n)||!Number.isInteger(p.fractionPpm)||p.fractionPpm<0||p.fractionPpm>1_000_000||typeof p.floor!=='bigint'||p.floor<=0n)throw Error('Invalid source fraction request');
 const burn=p.shares*BigInt(p.fractionPpm)/1_000_000n,remainder=p.shares-burn;
 return burn!==0n&&remainder!==0n&&remainder<p.floor?1_000_000:p.fractionPpm;
}
