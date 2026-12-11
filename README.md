# Magpi SDK

[Use Magpi from Claude Code, Codex or another agent](docs/agent.md).

A TypeScript SDK and market-making harness for Magpi, a liquidity program on Solana that keeps liquidity in price bins and charges adaptive fees.

It does three things:

1. **Reads** a pool, a position or a wallet as it stood at one slot.
2. **Plans** every trader and liquidity-provider flow as unsigned transactions, with a preview of what will happen and what it costs.
3. **Leaves signing and sending to you.** The SDK never holds a key.

On top of that sit two places meant to grow: `analytics` (read-only views such as a position's price range, value and fees) and `strategies` (a small interface for market-making logic, with a worked example).

> Status: pre-release. The package is not published yet and the API can still change.

## Quick start

```ts
import {Connection, PublicKey} from '@solana/web3.js';
import {Magpi, describePosition} from '@magpi/sdk';

const magpi = new Magpi(new Connection(process.env.MAGPI_RPC_URL!, 'confirmed'));
const pool = new PublicKey('...');
const owner = wallet.publicKey;

// Open a position: 12 bins each side of the current price, spread evenly.
const plan = await magpi.plan.openPosition({
  pool, owner,
  range: {below: 12, above: 12},
  maxBaseAtoms: 500_000_000n,   // token atoms, as bigint
  maxQuoteAtoms: 40_000_000n,
});

console.log(plan.preview);   // bins, price range, atoms that leave the wallet
console.log(plan.rent);      // rent paid, the part that is never refunded
console.log(plan.warnings);  // read these before signing

// Simulate, then get transactions with a fresh blockhash and a tight compute limit.
const ready = await magpi.prepare(plan, {microLamports: 5_000n});
for (const {transaction} of ready.plan.transactions) {   // one entry unless plan.atomic is false
  transaction.sign([wallet]);
  const signature = await connection.sendTransaction(transaction);
  await connection.confirmTransaction(signature, 'confirmed');   // each must land before the next
}

// Later: where is it, what is it worth?
const {pool: snapshot, position} = await magpi.position({pool, owner, positionId: plan.preview.positionId});
console.log(describePosition(snapshot, position!));
```

## The flows

Every flow is one call on `magpi.plan` and returns a `Plan`.

| Call | What it does | Instructions it builds |
|---|---|---|
| `swap` | Trade one token for the other | `swap` |
| `createPool` | Create a pool, optionally with its first position | `initialize_pool`, then the open below |
| `openPosition` | Open a position and fund it | page and position storage, `add_liquidity` |
| `deposit` | Add to a position | storage for new bins only, `add_liquidity` |
| `recentre` | Move a position to a new range | one `move_liquidity`, storage resized |
| `withdraw` | Take part of a position out | `remove_liquidity`, position shrunk |
| `settleFees` | Reinvest and/or claim earned fees | `compound_fees`, `claim_swap_fee` |
| `exit` | Withdraw everything, claim, close | `remove_liquidity`, `claim_swap_fee`, `close_position` |
| `syncActiveBin` | Move a pool's price without a trade | `sync_active_bin` |

Reading: `magpi.pool`, `magpi.position`, `magpi.findPools`, `magpi.findPositions`, `magpi.quote`.

Details for each flow are in [docs/flows.md](docs/flows.md). The ideas behind them (bins, pages, rent, fee policies, anchors) are in [docs/concepts.md](docs/concepts.md).

## Rules the SDK follows for you

These are built into every flow, so you get them without asking.

- **One transaction.** Token-account setup, SOL wrapping, storage, the Magpi instruction and cleanup travel together: the flow lands entirely or not at all. A second transaction appears only when the 1232-byte packet forces it, and the plan says so.
- **Fewest instructions.** Moving a position is one token-free `move_liquidity`. It is never a withdraw and reopen.
- **Exact storage, least rent.** Bin pages and positions grow by exactly what the action fills, and a position shrinks back in the same transaction, which refunds its rent. Page rent is never refunded, so the SDK refuses to create a page that would receive nothing, and warns whenever a plan creates one.
- **One snapshot.** A quote and the swap built from it use the same state, read at one slot. For pools priced against an external pool, that pool's accounts are part of the same read.
- **Refuse offline, with a reason.** A plan that cannot work is rejected before it is built, with what went wrong and what to do (`MagpiPlanError`), instead of failing on chain.
- **Positions always come with their price range.**

## What a `Plan` holds

```ts
plan.transactions   // in order; each has an unsigned `transaction`, its `signers` and its size
plan.atomic         // true when the whole plan is one transaction
plan.preview        // what will happen: bins, prices, amounts (flow-specific)
plan.rent           // lamports paid, refunded, and the never-refunded page part
plan.warnings       // things to read before signing: {code, message}; branch on `code`
plan.describe()     // all of the above as plain JSON (with a schemaVersion), every instruction decoded
```

`magpi.simulate(plan)` runs it against current state without a signature. `magpi.prepare(plan)` simulates, throws a diagnosed error if it would fail, and returns transactions with a fresh blockhash and a compute limit sized from the simulation (priority fees are charged on the limit, not on use).

## Units

- Token amounts are **atoms** as `bigint`. `toAtoms('1.5', 9)` and `fromAtoms(1500000000n, 9)` convert.
- Prices are human units, **quote per base**. "Base" and "quote" are the pool's own order (the base mint sorts below the quote mint by address), which is not always how people quote a pair: every price helper takes `inverse: true` for base per quote.
- Bins are integers. `binPrice(pool, bin)` and `binFromPrice(pool, price, rounding)` convert, with the rounding direction always explicit.
- Fee rates are parts per billion (`1_000_000` is 0.1%). Bin steps are basis points.

## Layout

```
src/client/       the online layer: read state, plan flows, simulate, prepare
src/analytics/    read-only views computed from snapshots
src/strategies/   the strategy interface and reference strategies
src/shapes/       the liquidity-shape interface and the built-in shapes
contrib/          community strategies, shapes and analytics (in the repo, not the package)
core/             low-level builders, decoders, previews and planners (generated; see below)
api/              the recorded public interface; CI fails when it changes unreviewed
examples/         runnable, read-only scripts
tests/            unit tests, and replays of recorded pools
tools/            checks and the fixture recorder
```

`core/` is exported from the upstream Magpi SDK and is not edited here; `npm run check:core` verifies every file against recorded hashes. It is available as `@magpi/sdk/core` for callers that manage their own snapshots; that entry follows the contract and is not covered by the compatibility policy. Its pricing math runs in a WebAssembly binding shipped with the package.

## Try it without risk

Everything in `examples/` (in the repository, not the package) is read-only: it plans and simulates, and never signs.

```sh
npm ci
export MAGPI_RPC_URL=...            # any mainnet RPC endpoint

# Pools of a pair, and a wallet's positions with range, value and fees
MAGPI_MINT_A=<mint> MAGPI_MINT_B=<mint> MAGPI_OWNER=<wallet> npx tsx examples/inspect.ts

# Plan and simulate every flow for a pool and a wallet
MAGPI_POOL=<pool> MAGPI_OWNER=<wallet> MAGPI_POSITION_ID=1 npx tsx examples/simulate-flows.ts

# Plan and simulate creating a pool with its first position
MAGPI_CREATOR=<wallet> MAGPI_MINT_A=<mint> MAGPI_MINT_B=<mint> MAGPI_PRICE_OF=<mint> MAGPI_PRICE=86.5 MAGPI_POLICY=regime npx tsx examples/create-pool.ts
```

## Development

```sh
npm ci
npm run check    # generated-core integrity, boundary scan, typecheck, tests, packaged-consumer test
```

Tests run offline. `tests/fixtures` holds pools recorded with `tools/record-snapshot.ts`, together with what the program paid out for a simulated swap at that moment: the SDK's quotes are checked against that payout to the atom.

## Current limits

- **Node.js only** (version 20.18 or later), ES modules. Browsers are not supported yet.
- **Token-2022 pools:** the caller resolves the transfer context with `resolveTokenContext` from `@magpi/sdk/core` and passes it as `tokenContext` (swaps: `hookAccounts`). The SDK fails with that instruction instead of guessing.
- **Anchor Adaptive pools:** an admitted anchor is found automatically from the pool. This is verified against mainnet for Raydium CPMM anchors; PumpSwap and Meteora DAMM v2 anchors follow their documented layouts and are covered by unit tests only. Admitting a pair's first anchor needs the anchor accounts and launch proofs from the caller.
- **Very large exits** that do not fit one packet are staged over several transactions, in order, and the plan says so. Send each one only after the one before has confirmed.
- **Partial withdrawals** have no offline preview of the exact amounts paid; simulate to see them.

## Contributing

Strategies, liquidity shapes and analytics are the parts built to grow: each is a small interface the built-in ones implement too, so a contribution plugs in without changing any flow. Start in `contrib/` ([docs/extensions.md](docs/extensions.md)). The public interface changes only by addition ([docs/stability.md](docs/stability.md)). See [CONTRIBUTING.md](CONTRIBUTING.md). Agents working in this repository or building on the SDK should read [AGENTS.md](AGENTS.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
