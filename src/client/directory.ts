/**
 * Which bin pages a pool has.
 *
 * A pool keeps its bins in pages of 256 consecutive bin ids. The pool account
 * ends with a directory: one bitmap per side saying which pages hold liquidity
 * (base above the active bin, quote below it). Reading it tells a caller exactly
 * which pages a swap or a valuation needs, with no guessing and no scan.
 */

/** Bins per page. Page `p` holds bin ids `p * 256 .. p * 256 + 255`. */
export const BINS_PER_PAGE = 256;
/** Bytes of the directory at the end of the pool account. */
export const DIRECTORY_BYTES = 1040;

const SIDE_BYTES = 520; // 64 bitmap words and one summary word, 8 bytes each
const BITMAP_WORDS = 64;
const PAGE_INDEX_BIAS = 2048;

/** The page that holds `binId`. */
export const pageOfBin = (binId: number): number => Math.floor(binId / BINS_PER_PAGE);

/** The distinct pages that hold `binIds`, ascending. */
export const pagesOfBins = (binIds: readonly number[]): number[] => [...new Set(binIds.map(pageOfBin))].sort((a, b) => a - b);

/** Every page from the lowest to the highest of `pages`, inclusive. */
export function pageSpan(pages: readonly number[]): number[] {
  if (pages.length === 0) return [];
  const low = Math.min(...pages), high = Math.max(...pages);
  return Array.from({length: high - low + 1}, (_, i) => low + i);
}

function pagesOfSide(directory: Buffer, offset: number): number[] {
  const pages: number[] = [];
  for (let word = 0; word < BITMAP_WORDS; word++) {
    const bits = directory.readBigUInt64LE(offset + word * 8);
    if (bits === 0n) continue;
    for (let bit = 0; bit < 64; bit++) if ((bits >> BigInt(bit)) & 1n) pages.push(word * 64 + bit - PAGE_INDEX_BIAS);
  }
  return pages;
}

/** The bin pages that hold liquidity, from the pool's own directory: bids below the price, asks above it. */
export type FundedPages = {
  /** Pages with base liquidity (asks), ascending. */
  base: number[];
  /** Pages with quote liquidity (bids), ascending. */
  quote: number[];
  /** Pages with liquidity on either side, ascending. */
  all: number[];
};

/** Read the funded pages from a pool account's data. */
export function fundedPages(poolData: Buffer): FundedPages {
  if (poolData.length < DIRECTORY_BYTES) throw new Error(`Pool account is too small to hold a ${DIRECTORY_BYTES}-byte directory`);
  const directory = poolData.subarray(poolData.length - DIRECTORY_BYTES);
  const base = pagesOfSide(directory, 0), quote = pagesOfSide(directory, SIDE_BYTES);
  return {base, quote, all: [...new Set([...base, ...quote])].sort((a, b) => a - b)};
}

/**
 * The pages a swap can fill, ascending.
 *
 * Buying base raises the price and consumes base liquidity at or above the
 * active bin; selling base lowers it and consumes quote liquidity at or below.
 */
export function swapPages(funded: FundedPages, activeBinId: number, buyBase: boolean): number[] {
  const activePage = pageOfBin(activeBinId);
  return buyBase ? funded.base.filter(page => page >= activePage) : funded.quote.filter(page => page <= activePage);
}
