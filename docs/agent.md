# Use Magpi from an agent

Build the checkout with `npm ci && npm run build`. Invoke `node bin/magpi.mjs --help`, or use the `magpi` executable after installing the tarball produced by `npm pack`. Set MAGPI_RPC_URL in the calling environment. Claude Code and Codex can invoke the same shell command. The checkout includes project skill entries for both hosts. In a separate project, copy the packaged skills/magpi-lp into the project's .claude/skills or .agents/skills directory respectively, or point another shell-capable agent at its SKILL.md. This integration needs no MCP server.

## Requests

Invoke `magpi ACTION [--json] < request.json`. All addresses are base58, ids and atom amounts are decimal integer strings. The input follows the public planner types, including their optional settings. See [flow examples](flows.md). Human output shows the unsigned preview. JSON also includes the instruction breakdown. The CLI has no signing or sending command.

| LP intent | Command | Inputs to resolve |
|---|---|---|
| Discover and read | findPools, pool, findPositions, position | mintA and mintB for discovery, pool address for pool, owner and optional pool for listing, pool/owner/positionId for position |
| Create pool | createPool | creator, both mints, binStepBps, minFeeRatePpb, feePolicy, initial price or bin, optional initial deposit |
| Open or add | openPosition, deposit | pool, owner, funding or both token atom limits, positionId for top-up |
| Move range | rebalance or recentre | position key, optional centre, range, shape |
| Redistribute | reshape | position key and shape, preserving held bin ids |
| Withdraw | withdraw | position key, percent, optional selected bins and minimum receipts |
| Claim or compound | claim, compound, settleFees | position key. Use settleFees for combined or single-token claims |
| Close | close or exit | position key, optional minimum receipts |
| Direct Magpi swap | quote, swap | pool, user, sell, amountInAtoms, slippageBps or minimum output |
| Sync pool price | syncActiveBin | pool, payer, target bin or price |

For “deposit 2 SOL in MEME/SOL” resolve the mints and pool first. If the LP wants a new position, the request is:

    {"pool":"<selected pool>","owner":"<public address>","funding":[{"mint":"<wrapped SOL mint>","amount":"2"}],"shape":"spot"}

The planner wraps native SOL as needed. With only one mint supplied, the other mint's deposit limit is zero. For two-sided funding, add the other mint and amount. Openings target 5 or 10 funded bins on Anchor Adaptive (5 per side when both are supplied), and 34 or 69 on Regime Adaptive. Set range to {"fundedBins":12} or provide explicit bins or price bounds. The preview reports actual allocations after rounding and warns about unplaced bins. A top-up defaults to the position's existing bins.

Swap and quote preview a direct Magpi pool with 300 bps default CLI slippage. External routing via Jupiter, Titan or DFlow is a separate integration. Token principal, fees and range are available from the SDK. USD valuation, history-adjusted PnL, alerts, automated strategies and wallet execution are outside this initial CLI. Network fees use the RPC quote for the unsigned messages and may change before signing. A missing quote is shown as unavailable.
