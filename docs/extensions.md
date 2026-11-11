# Strategies, shapes and analytics

The SDK has three extension points. Each is a small interface; the built-in
ones are ordinary implementations of it, so a contributed one plugs in the
same way and no flow has to change.

| Extension | Interface | Used by | Lives in |
|---|---|---|---|
| Strategy | `Strategy` (`strategies`) | `strategies.evaluate` | `src/strategies/`, `contrib/strategies/` |
| Shape | `LiquidityShape` (`shapes`) | the `shape` option of `openPosition`, `deposit`, `recentre`, `createPool` | `src/shapes/`, `contrib/shapes/` |
| Analytics | a function from a snapshot to plain data | anything | `src/analytics/`, `contrib/analytics/` |

## In the package

These are covered by the compatibility policy (`docs/stability.md`).

| Name | Kind | What it does |
|---|---|---|
| `recentreOnDrift` | strategy | Re-centres a position with one move when the price drifts more than a set number of bins from its middle. A reference example, not a recommendation. |
| `spot` | shape | The same value in every bin. |
| `curve` | shape | Most value near the centre, tapering outward. |
| `bidAsk` | shape | Most value at the edges, least near the centre. |
| `describePosition` | analytics | A position's range and prices, principal, unclaimed fees, credit and value. |

## In `contrib/`

None yet. See `contrib/README.md`.

## Adding one

1. Start in `contrib/<kind>/<name>/` with `index.ts`, `README.md` and
   `<name>.test.ts`. Import the SDK only from `src/index.js`, as a user would.
2. **A strategy** implements `Strategy<Config>`: `name`, `describe(config)`
   and `decide(context, config)`. It decides from the snapshot it is given,
   returns `hold` or an unsigned plan, and keeps every threshold in `Config`.
3. **A shape** implements `LiquidityShape`: `name`, `description` and
   `weights(bins, centre)`, returning one whole weight from 1 to 65,535 per
   bin. It is a pure function of its input. The SDK checks the result.
4. **Analytics** take a `Pool`, a `Position` or decoded events and return
   plain data. They build no transaction and read nothing on their own.
5. Test it offline: `tests/support` replays recorded mainnet pools.
6. Open a pull request. Graduating into the package is a separate, later
   step (`contrib/README.md`).
