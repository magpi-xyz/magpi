# Concepts

What you need to know to use the SDK well. Each section ends with what it means in practice.

## Bins

A pool's price lives on a grid. Bin `id` holds the price `(1 + step)^id`, where `step` is the pool's bin step (10 basis points gives bins 0.1% apart). One bin is the **active bin**: the pool's current price.

Liquidity sits in bins. Bins **above** the active bin hold the base token (they are asks: they sell base as the price rises). Bins **below** hold the quote token (bids). The active bin can hold both.

*In practice:* a deposit above the price needs base, below needs quote. Offer the wrong token for a range and nothing can be placed: the SDK refuses with `NoTarget`.

## Base, quote and price direction

A pool orders its two mints itself: the **base** mint is the one whose address sorts lower. Prices are quote per base. That is not always the direction people quote a pair in.

*In practice:* read `pool.base.mint` and `pool.quote.mint` before interpreting a price. Every price helper accepts `inverse: true`. When creating a pool you state the price per named mint (`initialPrice: {of: mint, price}`), so the direction cannot be mistaken.

## Pages

Bins are stored in **pages** of 256 consecutive bin ids. A page is a shared account: every liquidity provider's bins on that range live in it. A page starts with only as many slots as were needed and grows on demand.

**Page rent is never refunded.** There is no instruction that shrinks or closes a page.

*In practice:* a range that reaches a page nobody has used yet pays for it permanently. The SDK sizes pages to exactly the bins being filled, refuses to create a page that would receive nothing, and adds a warning to any plan that creates one. If rent matters, pick a range on existing pages (`pool.funded` lists them).

## Positions

A position is an account owned by one wallet in one pool, identified by a position id. It holds one **row** per bin it has liquidity in, plus two balances:

- **fee credit**: earned swap fees not yet claimed;
- **principal credit**: principal that is not in any bin (a move parks what no target bin can take).

Position rent is refundable: shrinking a position returns the rent of the rows removed, and closing it returns all of it.

*In practice:* the SDK grows a position by exactly the rows an action needs and shrinks it in the same transaction. `describePosition` shows rows, capacity and the rent the account holds.

## Moving liquidity

`move_liquidity` takes liquidity out of some of a position's bins and places it in others, in one instruction. No token leaves the pool's vaults, so there is no token account in it and no transfer fee. It can also reinvest earned fees and, when the path is clear, move the pool's active bin.

*In practice:* use `plan.recentre` to change a position's range. It is always one instruction and never a withdraw and reopen.

## Moving the price without a trade

A pool's active bin normally moves when someone trades. It can also be moved directly (`sync_active_bin`), but only across bins that hold nothing a swap in that direction would fill, so a sync can never step over anyone's quote.

A liquidity provider who is alone in a pool, and whose price has gone stale, wants exactly that: re-price before an arbitrageur trades against the stale quote. Their own range is in the way of a standalone sync. A **synchronized move** solves it in one instruction: it lifts the range first, then moves the active bin, then lays the range down around the new price.

*In practice:* `plan.recentre({centre, syncPoolPrice: true})`. It needs the exact live active bin and fails closed if anything changed.

## Fee policies

A pool has one of two fee policies, fixed at creation.

- **Regime Adaptive.** The fee starts at the pool's minimum and rises with recent volatility, then decays. It needs nothing outside the pool.
- **Anchor Adaptive.** Each fill is priced against one designated external pool of the same pair, the **anchor**: the pool pays what the anchor would pay, improved by a small edge, as long as that is at least as good for liquidity providers as the pool's own bin price plus the minimum fee. Otherwise the fill falls back to the bin price and minimum fee.

*In practice, for Anchor Adaptive:*

- A quote reports `anchor.fallback` and `anchor.targetShortfallAtoms`. A fallback fill is not a loss, but it is not competitive with the anchor either.
- The anchor's accounts are part of every swap. The SDK finds them from the pool and reads them in the same call as the pool. Never mix a pool read with an anchor read from another moment: the quote will be wrong.
- The minimum fee is part of the pool's identity. It sets the worst case for a liquidity provider per fill and how far the active bin can sit from the anchor's price before one side stops matching it.

## Rent, in one place

| Account | Who pays | Refundable |
|---|---|---|
| Pool and its two vaults | the creator, once | no |
| Bin page | whoever first needs the slots | **no** |
| Position | the owner (or a payer) | yes: on shrink and on close |
| Token account | whoever creates it | yes, by closing it |

Every plan reports `rent.paidLamports`, the never-refunded `rent.pageLamports`, and `rent.refundedLamports`.

## Snapshots

Planners and quotes are exact only against a pool and its pages read at the same moment. The SDK's loaders read everything in one call and return the slot. A plan built from a snapshot guards itself with the active bin it expected: if the pool moved more than the allowed `slippageBins` before the transaction lands, it fails and nothing happens.

*In practice:* plan from fresh state, sign promptly, and plan again if it fails.
