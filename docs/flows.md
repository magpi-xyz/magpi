# Flows

Every flow is a method on `magpi.plan`, takes one input object and returns a `Plan`. All inputs share:

| Field | Meaning | Not on |
|---|---|---|
| `pool` | The pool's address | `createPool` (it makes one) |
| `owner` | The wallet that owns the position. A swap names its `user`, a new pool its `creator`. | |
| `payer` | Pays rent and fees; defaults to the owner | `createPool` (the creator pays) |
| `maxRentLamports` | Refuse the plan if the rent it pays, storage and token accounts together, exceeds this | `swap`, `syncActiveBin` |
| `microLamports` | Priority fee per compute unit. `prepare` keeps it. | |
| `tokenContext` | Token-2022 pools only (see README, "Current limits") | `swap` (it takes `hookAccounts`) |

Token accounts are handled for you. A missing one is created in the same transaction. For a wrapped-SOL side, native SOL is wrapped by exactly what the flow takes beyond the account's balance (a deposit that lets the price move, `slippageBins` above 0, wraps up to its maximum instead). A new pool's first deposit also wraps up to its maximum. A wrapped-SOL account the plan had to create is closed again at the end, so its rent and any unused SOL come back as native SOL; the owner funds that temporary account even when a separate `payer` is given. `wrapSol: false` and `unwrapSol: true | false` override that.

## Choosing bins: `range`

```ts
{below: 12, above: 12}                         // bins each side of the active bin, active included
{below: 12, above: 12, centre: 5716}           // around another bin
{lowerBin: 5704, upperBin: 5728}               // an explicit, inclusive range
{lowerPrice: '85.5', upperPrice: '87.5'}       // human prices, quote per base; rounds inward
{lowerPrice: 0.0114, upperPrice: 0.0117, inverse: true}   // base per quote
{bins: [5704, 5706, 5708]}                     // exactly these
```

## Choosing a spread: `shape`

`'spot'` (even, the default), `'curve'` (most near the centre) or `'bidAsk'` (most at the edges). Or pass `{id, weight}[]` with one weight per bin.

## swap

```ts
magpi.plan.swap({pool, user, sell: 'base' | 'quote' | mint, amountInAtoms, slippageBps?: 50, wrapSol?, unwrapSol?})
```

Quotes and builds from one snapshot. Creates the trader's token accounts if missing and wraps SOL by the exact shortfall. `preview` is the quote: input, output, minimum output, fee (charged in the **sold** token), average price, bins crossed and, for Anchor Adaptive pools, how the fill compares with the anchor. `magpi.quote(...)` returns the same quote without building.

At a bin boundary a few atoms of an exact input cannot be used. The quote reports them as `residualAtoms`; the swap submits `amountInAtoms` and the residual stays in the wallet.

On an Anchor Adaptive pool the fee is not fixed: when the pool's own bins are priced better than the anchor, the fee rises until the fill matches what the anchor pays. Read `effectiveFeeBps` on the quote; a plan whose fee is 1% of the input or more says so in `warnings`.

## createPool

```ts
magpi.plan.createPool({
  creator, mintA, mintB, binStepBps, minFeeRatePpb, feePolicy,
  initialPrice: {of: mintA, price: '86.5'},          // or initialActiveBinId
  deposit: {range: {below: 4, above: 4}, maxBaseAtoms, maxQuoteAtoms},   // optional
})
```

`mintA` and `mintB` name the pair in either order; everything per token is base and quote, as in every other flow. The base is the mint that sorts lower by address bytes: `canonicalPair(mintA, mintB)` returns `[base, quote]`, and the plan's preview says which is which.

Creation is permissionless. The pair, bin step, minimum fee and fee policy are the pool's identity and never change. The starting price is not part of the identity, and a pool opened away from the market price is arbitraged at once, so set it deliberately.

With `deposit`, the pool, its first page, the position and the deposit are one transaction. The request is validated against chain state first; what that finds comes back in `warnings`.

For an Anchor Adaptive pool on a pair whose anchor is already admitted, nothing more is needed. The pair's first Anchor Adaptive pool must pass `anchor` (the eight accounts, revision 1 and the launch proofs).

## openPosition

```ts
magpi.plan.openPosition({pool, owner, range, shape?, maxBaseAtoms, maxQuoteAtoms, positionId?, slippageBins?: 0})
```

One transaction: token accounts if missing, wrapped SOL if needed, exactly the page slots and position rows the deposit fills, then the deposit. `positionId` defaults to the lowest id the owner does not use in this pool. The maxima are the most that may leave the wallet; `preview.deposit` is what will.

Bins that receive nothing at the current price (for example bins above the price when no base is offered) are reported in `preview.unplacedBins` and cost no storage.

## deposit

```ts
magpi.plan.deposit({pool, owner, positionId, maxBaseAtoms, maxQuoteAtoms, range?, shape?})
```

Without `range` it adds to the bins the position already holds, which needs no new storage and no rent.

## recentre

```ts
magpi.plan.recentre({pool, owner, positionId})                                   // same width, around the active bin
magpi.plan.recentre({pool, owner, positionId, range: {below: 5, above: 5}, shape: 'curve', compoundFees: true})
magpi.plan.recentre({pool, owner, positionId, centre: {price: '87.1'}, syncPoolPrice: true})
```

One `move_liquidity`. No token leaves the pool. Principal credit the position holds from an earlier move is placed again along with the bins.

A position that holds only one token can fill only one side of a range: bins above the price take base, bins below take quote. The plan warns when fewer bins are filled than asked for. Without `range`, the new range has as many bins as the position holds now, so give `range` to keep a width. Storage is resized to the new range in the same transaction, so narrowing refunds rent. `preview.to` is the bins that hold liquidity afterwards; `preview.requested` is the bins asked for (a side the position has nothing to place in stays empty). `preview.parked` is anything that could not be placed and stays in the position as principal credit.

`syncPoolPrice: true` (with `centre`) also moves the pool's active bin to the centre in the same instruction, and the plan warns that the pool's price changes.

When the position is out of range, the pool's active bin sits in empty bins, where anyone can move it without a trade. The plan warns in that case: check the price against the market, or give `centre` yourself. See "Moving the price without a trade" in concepts.md.

## withdraw

```ts
magpi.plan.withdraw({pool, owner, positionId, bins?, percent?: 100, minBaseAtoms?, minQuoteAtoms?, unwrapSol?})
```

Withdraws `percent` of each selected bin and shrinks the position to the rows that remain. Earned fees stay in the position. `principalCredit: true` also pays out principal held outside bins; that is the default when every bin is withdrawn in full. To take everything, claim the fees and get the position rent back, use `exit`.

## settleFees

```ts
magpi.plan.settleFees({pool, owner, positionId})                    // claim both tokens
magpi.plan.settleFees({pool, owner, positionId, claim: 'quote'})    // one token only
magpi.plan.settleFees({pool, owner, positionId, compound: true})    // reinvest, then claim the rest
```

`compound` reinvests fees into the bins the position holds without any token leaving the pool; the claim that follows pays only what was not reinvested. `preview.feesBefore` is what the position has earned.

## exit

```ts
magpi.plan.exit({pool, owner, positionId, minBaseAtoms?, minQuoteAtoms?, unwrapSol?})
```

Withdraws all liquidity and principal credit, claims every fee, closes the position and returns its rent. One transaction for most positions; one that does not fit a packet is staged over several transactions, and the plan warns that they are not atomic together. `minBaseAtoms` and `minQuoteAtoms` are available for positions of up to 64 bins.

## syncActiveBin

```ts
magpi.plan.syncActiveBin({pool, payer, target: {bin} | {price}})
```

Moves the active bin when no liquidity is in the way. There is no offline preview: simulate it. A liquidity provider whose own range blocks the path uses `recentre` with `syncPoolPrice` instead.

## Reading

```ts
const pool = await magpi.pool(address);                       // state, tokens, pages, anchor, quote context
const {pool, position} = await magpi.position({pool, owner, positionId});
describePosition(pool, position);                             // range, value, unclaimed fees, rent
await magpi.findPools(mintA, mintB);
await magpi.findPositions({owner});
```

`findPools` and `findPositions` use `getProgramAccounts`, which some RPC providers restrict.

## Errors

| Error | Meaning | What to do |
|---|---|---|
| `MagpiPlanError` | The plan would fail; `code` names why (`Dust`, `NoTarget`, `Inventory`, ...) | Change the request as the message says |
| `MagpiSimulationError` | The simulation failed; `diagnostic` names the program error and a next step | Follow `diagnostic.nextAction`; never loosen limits automatically |
| `AtomicTransactionError` | An action does not fit one transaction (size or account count) | Use a smaller range or fewer bins |
| `CreationError` | A new pool's terms were refused; `code` names the part (`mint`, `anchor`, `duplicate`, ...) | Change the terms as the message says |
| `IncoherentReadError` | The pool kept changing during the read | Retry |
| `AccountNotFoundError` | A required account does not exist | Check the address |
| `Error` | The request itself is invalid (a bad range, a missing option) | Fix the input the message names |
