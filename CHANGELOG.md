# Changelog

Every release is listed here, newest first. Versions follow semantic versioning;
while the version is `0.x`, a minor version may change the interface.

Each entry says what an integrator has to do, if anything.

## Unreleased

## 0.1.0

First release.

### Client
- `Magpi`: load a pool or a position at one slot, find pools and positions, quote a swap.
- Plans for every flow, each returned unsigned with a preview, the rent it pays and gets back, and warnings: `swap`, `createPool`, `openPosition`, `deposit`, `recentre`, `withdraw`, `settleFees`, `exit`, `syncActiveBin`.
- `simulate` and `prepare`: check a plan against the chain and size its compute limit before signing.
- Prices and ranges in human units, in either orientation of the pair.
- Regime Adaptive and Anchor Adaptive pools. The anchor's accounts are found from the pool alone.

### Analytics and strategies
- `describePosition`: range, value and fees of a position in human units.
- `Strategy` interface, `evaluate`, and one reference strategy, `recentreOnDrift`. Reference strategies are examples, not recommendations.

### Limits
- Node only; no browser build yet.
- Token-2022 pools need the transfer context passed by the caller.
- The first Anchor Adaptive pool of a pair needs the anchor's accounts and launch proofs passed by the caller.
