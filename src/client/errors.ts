/**
 * Errors a caller can act on.
 *
 * The preview engine reports a refusal as a short code (the same names the
 * program uses on chain). `MagpiPlanError` keeps the code and adds what it
 * means and what to do, so a plan that cannot work is refused offline with a
 * reason instead of failing on chain.
 */
const EXPLANATIONS: Record<string, string> = {
  NoTarget: 'No requested bin can take any of the offered amounts at the current price. Bins above the active bin take base, bins below take quote; offer the token the range needs, or move the range.',
  NothingPlaced: 'No target accepted any amount at the live active bin. Re-plan the bins around the current active bin.',
  Dust: 'An amount is too small. For liquidity: every bin a position holds must stay above the minimum position size, so use larger amounts or fewer bins. For a swap: the amount sits a few atoms from a bin boundary, so change it slightly.',
  Exhausted: 'The liquidity in reach runs out before the whole amount is filled. Use a smaller amount.',
  CallerLimit: 'The result does not meet a minimum or maximum the caller set (for a swap, minAmountOutAtoms is above what the pool pays). Loosen the limit on purpose, or change the amount.',
  BelowEntryFloor: 'A new bin would hold less than the minimum position size. Raise the amount per bin or use fewer bins.',
  Remainder: 'A partial withdrawal would leave a bin below the minimum position size. Withdraw that bin entirely or leave more in it.',
  Slippage: 'A minimum or maximum the caller set was not met. Refresh and re-plan; widen the bound only on purpose.',
  QuoteExpired: 'The active bin is not the one the plan expected. Re-read the pool and re-plan.',
  Inventory: 'There is no liquidity left in that direction, or liquidity sits on the path of a price sync. Reduce the amount, or lift the liquidity in the way first.',
  Paused: 'This pool has that action paused (swaps or deposits). Nothing can be done until it is re-enabled; withdrawals and claims still work.',
  PositionFull: 'The position has no free row for a new bin.',
  PageFull: 'A bin page has no free slot for a new bin.',
  NotHeld: 'The position does not hold the selected bins or credit. Re-read the position and re-plan.',
  AnchorDepth: 'The anchor pays nothing for this amount (it rounds to zero). Use a larger amount.',
  AnchorCapacity: 'The anchor cannot take the whole amount. Use a smaller amount.',
  AnchorHealth: 'The anchor pool is not in a state the program accepts.',
  AnchorAccounts: 'The anchor accounts are incomplete or do not match the pair.',
  AnchorRevision: 'The anchor record changed. Re-read the pool and re-plan.',
  ZeroOutput: 'The output rounds to zero. Use a larger amount.',
  TokenUnsupported: 'A token of this pool cannot be transferred this way (check its Token-2022 extensions).',
  Invalid: 'The request is inconsistent with the state it was planned against (a stale snapshot, a missing page, or arguments that do not fit together). Re-read and re-plan.',
  Math: 'An amount or bin is outside what the program can represent.',
  QuoteState: 'The pool state cannot be quoted. Re-read the pool; if it persists, report it.',
};

/** A flow that would fail, refused before anything is built. `code` is stable; the message explains what to do. */
export class MagpiPlanError extends Error {
  /** The flow that was refused, in words (for example "The swap"). */
  readonly action: string;
  /** The refusal, stable across releases (for example `Dust`, `NoTarget`, `Exhausted`). A minor release can add codes. */
  readonly code: string;
  /**
   * @param code - The refusal as the preview reported it.
   * @param action - The flow that was refused, in words.
   */
  constructor(code: string, action: string, options?: ErrorOptions) {
    super(`${action} would fail: ${code}. ${EXPLANATIONS[code] ?? 'Re-read the pool and simulate the transaction to see the program\'s own error.'}`, options);
    this.name = 'MagpiPlanError';
    this.code = code;
    this.action = action;
  }
}

/** Run a planning step; a bare refusal code from the preview becomes a `MagpiPlanError`. */
export function planning<T>(action: string, run: () => T): T {
  try { return run(); }
  catch (error) {
    if (error instanceof Error) {
      // Some previews raise `Error` whose whole message is the code.
      if (EXPLANATIONS[error.message]) throw new MagpiPlanError(error.message, action, {cause: error});
      throw error;
    }
    throw new MagpiPlanError(String(error), action, {cause: error});
  }
}
