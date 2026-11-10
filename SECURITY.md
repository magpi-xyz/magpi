# Security

## What this SDK does and does not do

It reads public chain state, plans transactions and returns them **unsigned**. It holds no keys, signs nothing and sends nothing. Signing and submitting are done by the caller with the caller's own wallet or signer.

A plan is a proposal. Before signing, check `plan.preview`, `plan.rent` and `plan.warnings`, and simulate it (`magpi.prepare` does). The transaction that lands is still checked by the program against live state; the SDK's previews do not replace that.

## Reporting a vulnerability

Please report privately to the maintainers and do not open a public issue with exploit details. Include what you found, how to reproduce it and what you think the impact is.

## Scope

- This repository: the client layer, analytics, strategies, examples and tooling.
- `core/` is generated from the upstream Magpi SDK. Reports about it are welcome here and are passed upstream.
- The on-chain program is not in this repository.

## For contributors

- Never commit keys, wallet files, seed phrases, RPC endpoints or URLs. `npm run check:boundary` fails the build on them.
- Tests and examples are read-only: they plan and simulate, and never sign or send.
- A strategy returns a plan; it never executes one.
