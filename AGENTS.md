# Guide for agents

This file is for an AI agent that drives Magpi through this SDK, or that changes this repository. It is short on purpose: the SDK does most of the work if you call it the intended way.

For conversational LP requests use [the shared skill](skills/magpi-lp/SKILL.md) and [CLI inputs](docs/agent.md).

## Driving Magpi

**Use one call per intent.** Every flow is a method on `magpi.plan` (see the table in README.md). Do not assemble instructions yourself, and do not chain flows to imitate another one.

| You want to | Call | Never do this instead |
|---|---|---|
| Move or resize a position | `plan.recentre` | withdraw, close and reopen |
| Leave a position | `plan.exit` | withdraw, then claim, then close as three plans |
| Start a pool with liquidity | `plan.createPool` with `deposit` | create the pool, then open in a second plan |
| Re-price a stale pool you provide liquidity to | `plan.recentre` with `centre` and `syncPoolPrice: true` | a standalone sync (your own range blocks it) |
| Reinvest and collect fees | `plan.settleFees` with `compound: true` | a claim followed by a deposit |

**Read the plan before you sign anything.**

1. `plan.warnings`: stop and tell the person if any warning is unexpected. Branch on `warning.code`, never on the message text. `newPages` means rent that never comes back.
2. `plan.rent`: `paidLamports` leaves the wallet; `pageLamports` of it is never refunded.
3. `plan.preview`: the bins, the price range and the atoms that move. Check it matches the intent.
4. `plan.atomic`: when `false`, the plan is several transactions and can stop halfway.
5. `plan.describe()` gives all of it as JSON, with every instruction decoded. Log it.

**Then prepare, sign, send.** `magpi.prepare(plan)` simulates and returns transactions with a fresh blockhash and a tight compute limit. If it throws `MagpiSimulationError`, read `error.diagnostic`: it names the program error and the next step. `diagnostic.automaticRetry` is always `false`: a failure is never permission to retry with looser limits.

**After sending.** A timeout is not a failure. Check the original signature with `assessMagpiSubmission` before planning the same action again, or you may do it twice.

## Rules that hold everywhere

- **Options are checked.** A misspelled or unknown option is refused with a `TypeError` naming the option meant; fix the name rather than dropping it.
- **Amounts are atoms, as `bigint`.** Convert with `toAtoms` and `fromAtoms`. Never pass a JavaScript number for an amount.
- **Prices are quote per base in the pool's own order.** Check `pool.base.mint` and `pool.quote.mint`; pass `inverse: true` when the person thinks in the other direction.
- **Never reuse a snapshot across actions.** Plan from fresh state each time, and sign promptly. What protects a stale plan differs by flow: a swap lands only within `slippageBps`; a deposit or move lands only if the active bin is within `slippageBins` of the one planned against; a withdraw, exit or claim has no price guard beyond the minimum amounts you set, and pays whatever the position is worth when it lands. Sending the same plan twice is never safe.
- **Never widen a limit on your own.** `slippageBins`, `slippageBps`, `maxRentLamports` and the minimum amounts are the person's limits. If a plan fails inside them, report it.
- **`MagpiPlanError` means the plan would fail.** It has a `code` (for example `Dust`, `NoTarget`, `Inventory`) and a message that says what to change. Do not work around it by splitting the action.
- **When you show a position, show its price range.** `describePosition` returns it with the value and unclaimed fees.
- **The SDK never signs or sends.** Keys stay with the wallet or signer the person chose.

## Changing this repository

- `core/` is generated. Do not edit it; `npm run check:core` fails if you do. A change there belongs upstream.
- New read-only views go in `src/analytics/`. New market-making logic goes in `src/strategies/` and implements `Strategy`. Both need tests.
- Keep thresholds and tuned numbers out of the source. A strategy takes them as configuration.
- No URLs, endpoints, keys or wallet files anywhere in the repository. `npm run check:boundary` enforces it. Read an RPC endpoint from `MAGPI_RPC_URL`.
- Examples and tests must stay read-only: plan and simulate, never sign or send.
- Run `npm run check` before you propose a change.
