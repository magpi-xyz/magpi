# Contributing

Thank you for helping. This page says where things go and what a change needs.

## Where things go

| You want to add | Put it in | It must |
|---|---|---|
| A new strategy, shape or analytics view | `contrib/<kind>/<name>/` first | follow `docs/extensions.md`; it graduates into `src/` later |
| A read-only view: position or pool statistics, fee income, performance from events | `src/analytics/` | take a snapshot or decoded events and return plain data; build no transaction |
| Market-making logic | `src/strategies/` | implement `Strategy`; return a decision and, to act, an unsigned plan; never sign or send |
| A way to spread liquidity | `src/shapes/` | implement `LiquidityShape`; be a pure function of its input |
| A new flow, or a fix to one | `src/client/` | return a `Plan`; follow the rules below |
| A faster or cheaper implementation | where the code is | keep every output identical: the recorded-pool tests must pass unchanged |
| A runnable script | `examples/` | be read-only: plan and simulate only |

`core/` is generated from the upstream Magpi SDK and is not edited here. If something in it is wrong or missing, open an issue describing it.

## Rules for flows

A flow in `src/client/` keeps the promises the README makes:

- everything the flow needs is in **one transaction**, unless the packet size makes that impossible;
- it uses the **fewest instructions** the program offers for the job;
- it pays for **exactly the storage it fills**, shrinks positions back, and never creates a page that receives nothing;
- it plans from **one snapshot**;
- it **refuses offline with a reason** when the plan cannot work;
- it reports rent and warnings on the plan.

## Rules for strategies

- Every threshold and tuned number is **configuration**, with no default that suits only one market.
- A strategy decides from the snapshot it is given. It does not read the clock, the network or files on its own.
- `describe(config)` says in plain words what it watches and what it does.
- It comes with a test that feeds it snapshots and checks the decisions.

## Tests

```sh
npm run check
```

That runs the generated-core integrity check, the boundary scan, the type check, the tests and a packaged-consumer test. Tests run offline.

To test against a real pool, record it:

```sh
MAGPI_RPC_URL=... npx tsx tools/record-snapshot.ts <name> <pool> <owner> [positionId]
```

This writes `tests/fixtures/<name>.json`: the pool's raw accounts at one slot and what the program paid for a simulated swap each way. It is read-only. A test replays the fixture with `MemoryChain.fromFixture`.

## The public interface

The public interface changes like a deployed contract: by addition only.
Read `docs/stability.md` before changing anything exported. `api/*.api.md`
records the interface; `npm run check` fails when it changes, so the change
is visible in review. Run `npm run api:update` to accept it.

## Changelog

A change an integrator can see (a new flow or option, a changed default, a new warning or refusal, a fix) adds a line under "Unreleased" in `CHANGELOG.md`, saying what they have to do, if anything.

## What must never be committed

- Keys, wallet files, seed phrases.
- RPC endpoints or any URL. Read the endpoint from `MAGPI_RPC_URL`.
- Anything that signs or sends a transaction in tests or examples.

`npm run check:boundary` scans for these and fails the build.

## Style

- TypeScript, ES modules, strict mode.
- Amounts are `bigint` atoms. Prices are quote per base unless `inverse` is passed.
- Say what a function does and why in a comment above it, in plain words. Explain a term the first time you use it.
- Errors tell the caller what happened and what to do next.

## Licence

By contributing you agree that your contribution is licensed under Apache-2.0, as the rest of the repository is.
