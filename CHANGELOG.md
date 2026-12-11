# Changelog

Every release is listed here, newest first. Versions follow semantic versioning;
while the version is `0.x`, a minor version may change the interface.

Each entry says what an integrator has to do, if anything.

## Unreleased

- Agent CLI and LP skill cover all nine unsigned planners. Openings accept mode-aware funded widths, deposits report per-bin principal and moves can retain the exact held bins.

**Breaking.** For the program as fixed after its November 2026 audit (upstream commit `3809090c`). Mainnet upgraded on 2 December 2026. Use newly created pools with this version. The previous layout cannot settle liquidity or swaps on the upgraded program.

- **Pool accounts are 66 bytes larger** and record the decimals both mints had when the pool was created. `decodeMarket`, `Pool.state` and `findPools` return them as `baseDecimals` and `quoteDecimals`. Nothing to do unless you size or decode pool accounts yourself: use `marketAccountSize` and `decodeMarket`.
- **A pool created before the upgrade is not read.** `findPools` leaves it out; `pool()` and every flow reject its address with `Invalid market monitoring account`. Use the pools created after the upgrade.
- **New refusals, each with a `MagpiPlanError` before anything is built.** The program refuses these on chain; handle the new codes as you handle the others.
  - `MintDecimals`: a Token-2022 mint of the pool no longer has the decimals the pool recorded (the mint was closed and created again). Quotes, swaps, position values and every liquidity flow are refused. The program still pays out the pool's other token, but no planner here builds that yet.
  - The core transfer-hook resolvers and swap builders also check this limit. They report `TokenUnsupported` before returning an oversized account list or swap instruction.
  - `HookAccounts`: the transfer-hook sections passed as `tokenContext` or `hookAccounts` hold more than 12 extra accounts across both tokens.
- An Anchor Adaptive pool cannot be created on a PumpSwap anchor that charges more than 6,000 bps in total fees (`CreationError`, code `anchor`). The program refuses swaps on such a pool; the `AnchorHealth` message now names this cause.
- Pool creation reports 66 more bytes of pool rent.

## 0.1.0

First release.

### Client
- `Magpi`: load a pool or a position at one slot, find pools and positions, quote a swap.
- Plans for every flow, each returned unsigned with a preview, the rent it pays and gets back, and warnings: `swap`, `createPool`, `openPosition`, `deposit`, `recentre`, `withdraw`, `settleFees`, `exit`, `syncActiveBin`.
- `simulate` and `prepare`: check a plan against the chain and size its compute limit before signing.
- Prices and ranges in human units, in either orientation of the pair.
- Every flow refuses an option it does not know, with a `TypeError` naming it and the option probably meant; nested options and range forms are checked too. Client methods report bad input as a rejected promise.
- Tokens are named base and quote everywhere a value is per token. `mintA`/`mintB` only name an unordered pair (`createPool`, `findPools`, `anchorAddress`); `canonicalPair` returns `[base, quote]`.
- Regime Adaptive and Anchor Adaptive pools. The anchor's accounts are found from the pool alone.

- Plan warnings carry a stable `code` (`PlanWarningCode`) and a `message` for people. `describe()` JSON has a `schemaVersion`.
- Entry points: `@magpi/sdk` (stable), `@magpi/sdk/analytics`, `@magpi/sdk/strategies`, and `@magpi/sdk/core` (generated, not covered by the compatibility policy). The public interface is recorded in `api/` and changes only by addition (`docs/stability.md`).

### Analytics, strategies and shapes
- `describePosition`: range, value and fees of a position in human units.
- `Strategy` interface, `evaluate`, and one reference strategy, `recentreOnDrift`. Reference strategies are examples, not recommendations.
- `LiquidityShape` interface, with `spot`, `curve` and `bidAsk` as its built-in implementations. Every flow that places liquidity accepts a shape by name, as an object (your own included) or as explicit weights.
- `contrib/` for community strategies, shapes and analytics before they join the package (`docs/extensions.md`).

### Limits
- Node only; no browser build yet.
- Token-2022 pools need the transfer context passed by the caller.
- The first Anchor Adaptive pool of a pair needs the anchor's accounts and launch proofs passed by the caller.
