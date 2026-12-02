# Maintainer notes (private)

This folder is private tooling. It is **not** part of any published snapshot: `publish-snapshot.mjs` leaves it out, and the boundary scan skips it because it names private things on purpose.

## What this repository is

The public-facing Magpi SDK, kept private until launch. It has two kinds of code:

- `core/`: generated from the private `hawksightco/magpi` repository (`sdk/typescript`), filtered by `export-manifest.json`.
- everything else: written here (client layer, analytics, strategies, examples, docs, tools).

## The boundary

`export-manifest.json` classifies every upstream SDK source file. Nothing is exported by default: a new upstream file fails the export until it is classified.

| Class | What happens | Files |
|---|---|---|
| `copy` | exported whole, with redactions | instruction builders, decoders, previews, planners, events, diagnostics |
| `pick` | only named symbols are kept | `index.ts`, `state.ts`, `token-badge.ts`, `strategy.ts`, and the page inspector from `hawkfi-pages.ts` |
| `exclude` | never exported | `hawkfi*` (product integration), `launch*` (operator rollout tooling), other-protocol allocation models, application accounting |

Also applied to every exported file:

- `redactions`: private source paths, document paths, commit ids and internal finding ids are removed from comments. Each redaction must still match, so a changed upstream comment is reviewed, not silently passed.
- `forbidden`: the export fails if any of these terms survive.

### Known disclosures (accepted or awaiting the owner)

1. **Pricing math ships compiled.** The WASM binding contains the fee and pricing code. Its name section (the internal Rust function names) is removed in the upstream build (`scripts/build-wasm.sh`, since magpi#164). What remains readable is the exported interface and the file names of about 26 Rust source files inside panic locations (for example `crates/magpi-math/src/fee_policy.rs`); the boundary scan skips the binary. It holds no source, and the deployed program binary is public. Open question for launch: ship the binary only (current), or also open the Rust crates.
2. **Fee defaults and presets** (`ANCHOR_ADAPTIVE_DEFAULTS`, `regimeAdaptivePreset`) are exported. They are the canonical creation tiers an integrator needs and are visible on chain in any pool that uses them. Confirm before launch; to drop them, turn `market.ts` into a `pick` with those symbols in `drop`.
3. **Test fixtures** in `tests/fixtures` hold public chain data: the mints and the external pools our anchors read, the three mainnet pool accounts in the layout before the December 2026 upgrade, and one PumpSwap pool. The two pool recordings themselves currently come from a local validator and a key made for that run (see below); their immutable minimum fees differ from the abandoned pools, so their addresses are distinct.
4. **`core/UPSTREAM.json`** records the upstream commit id and file hashes (no file names from the private repository).

## Re-exporting `core/`

When the upstream SDK changes:

```sh
# 1. A checkout of hawksightco/magpi with the commit fetched, and the SDK package that commit pins
#    (artifact `independently-built-unapproved-sdk` of its reproduction run).
node maintainers/export-core.mjs --from <path to magpi checkout> --ref <commit> --sdk-package <magpi-sdk-0.1.0.tgz>

# 2. Verify and test.
npm run check
```

The export verifies that the package's hash is the one pinned in upstream `release/candidate/pin.json` at that commit, so the WASM matches the audited build. Without `--sdk-package` the existing WASM is kept (only valid when no Rust or WASM source changed).

If the export fails:

- *not classified*: decide where the new upstream file belongs and add it to the manifest.
- *imports excluded module*: an exported file started depending on private code. Fix upstream, or pick only the symbols needed.
- *forbidden term*: add a redaction for a comment, or fix the wording upstream.
- *redaction matched nothing*: the upstream comment changed. Read it, then update or remove the redaction.

Current export: upstream PR #169 (`3809090c`, the audit fixes), with the SDK package that commit pins (`6441c0d5…`).

## Recording the pool fixtures

`tools/record-snapshot.ts` records a live pool. The two recordings in `tests/fixtures` were instead made on a local validator, to exercise on-chain initialization and swaps on fresh pools distinct from the three abandoned mainnet accounts:

```sh
npx tsx maintainers/record-local-fixtures.ts --program <magpi_program.so> --validator <solana-test-validator of the pinned Agave release>
npm run check
```

It loads the binary at the program id, creates both pools with the SDK's own planners and a key generated for the run, and runs `tools/record-snapshot.ts` against it. Run it again whenever the pool layout changes before the program is live.

After new mainnet pools exist, record them with `tools/record-snapshot.ts`, so the fixtures are live pools again.

The generated core exports `MAX_HOOK_EXTRAS`. The public planners use that same constant. Check `PUMPSWAP_MAX_TOTAL_FEE_BPS` in `src/client/errors.ts` against the program source on every re-export.

## Publishing at launch

The public repository is a fresh snapshot with no history, as was done for the Jupiter adapter.

```sh
node maintainers/publish-snapshot.mjs <empty target directory>
```

It copies the tracked files except this folder, runs the integrity and boundary checks inside the copy, and prints the remaining manual steps. It does not create a repository, push or publish a package.

Before running it:

- [ ] Owner confirms the known disclosures above.
- [ ] Owner confirms the licence (Apache-2.0 is in place, matching the Jupiter adapter repository).
- [ ] Decide whether `package.json` stays `"private": true` (blocks `npm publish`) and whether the `@magpi` npm scope is ours.
- [ ] Re-export `core/` from the released upstream commit.
- [ ] `npm run check` is green.
- [ ] Read the diff of the snapshot once by eye.
- [ ] Verify the snapshot uses the public Ubuntu CI runner so forks can run the checks.
- [ ] Commit the snapshot with a project identity, not a personal email (this private history carries one).

## Not done here yet

- Token-2022 transfer context is passed in by the caller, not resolved by the client.
- First admission of an anchor (the search for launch proofs) is left to the caller.
- PumpSwap and DAMM v2 anchor lookups are unit-tested only, not checked against a live pool.
- The Anchor helpers from the mainnet learnings (anchor mid price, competitive depth, range suggestion) arrive through `core/` when the upstream learnings PR lands; `recentre` then gains a "centre on the anchor" option.
- Browser support.
