---
name: magpi-lp
description: Discover Magpi pools and positions and preview pool creation, opening, top-ups, liquidity moves, fee management, withdrawals, swaps and closure from an LP's natural-language request.
---

Use the packaged magpi CLI with a public wallet address and the operator's configured MAGPI_RPC_URL. See docs/agent.md in the same package for commands and inputs. From a built source checkout invoke node bin/magpi.mjs. Pass JSON on stdin. Use --json to consume results.

1. Resolve the actual mints and pool. Use findPools for a pair and ask the LP to select when multiple pools match. Read pool before choosing settings. For an existing position use findPositions and inspect position. Never guess a mint, token precision, owner or position id.
2. Translate the LP's requested amounts into funding entries. For a manual opening use Spot and omit range for the mode-specific funded width. Explain the side funded and let the LP edit amount, range and shape independently. Never insert an entry swap or activate a strategy as a consequence of choosing a shape.
3. For moves clarify whether to recenter the range (rebalance) or keep its bins (reshape). Clarify withdrawal percentage before planning. Closing claims and exits. Pool creation needs explicit fee terms and starting price. A direct Magpi swap requires the LP to choose that venue. The CLI default is 3%. Discuss 1–3% for large caps and 5% for very volatile pairs. Up to 10% requires an explicit choice in extreme volatility. Disclose minimum output and slippage, and retain the LP's limit on retries.
4. Automatically present the unsigned result after planning and every edit. Show pool, mints, funded bins, active bin and range where available, amount debited per token, rent paid, non-refundable page costs, rent returned, network fee estimate and warnings. Show each added bin's allocation as a monospace table. Explain that a token-only deposit can still require SOL for costs. Compare current and proposed positions for moves. For staged plans disclose that later stages can fail after earlier stages land.
5. Keep chain reads and proposed balances clearly labeled. Position reports use pool-implied quote value. Mark USD valuation, circulating market cap, historical fees and PnL unavailable unless supplied by a verified source with units and timestamp. Preserve unknown values. A preview never establishes a fill. If an external wallet executed an action, verify the signature and read the actual position before reporting confirmation or proposing another deposit.

This interface supports manual actions. An explicit request for a routed swap or named automation requires a separately supported integration. Explain the capability boundary and let the LP choose the next action.
