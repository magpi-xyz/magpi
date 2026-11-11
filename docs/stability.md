# Compatibility policy

This SDK builds transactions that move money, and other people's code and
agents depend on it. It changes the way a deployed contract does: by
addition, rarely and visibly, never by quietly doing something else.

## What is covered

Everything exported from `@magpi/sdk`, `@magpi/sdk/analytics` and
`@magpi/sdk/strategies`. The exact list is recorded in `api/*.api.md`; CI
fails when the code and the record disagree, so every change to the public
interface shows up in review.

Not covered: `@magpi/sdk/core` (generated from the upstream program SDK; it
follows the contract and can change in any release), anything not exported,
and the wording of messages.

## Versions

Semantic versioning. Until 1.0, a minor version (0.x) may make a breaking
change, listed in the changelog; from 1.0, only a major version can.

## Never in a minor or patch release

- Removing or renaming an export, a field or an option.
- Narrowing what a function accepts, or widening what it can return beyond
  the documented open sets below.
- Changing what a function does with the same input: its units, rounding
  direction, defaults, which transactions a flow builds, or what it refuses.
  If behaviour has to change, add a new function or an option and keep the
  old one working.
- Changing the meaning of a `MagpiPlanError` code or a `PlanWarning` code.

## Allowed in a minor release

- New exports, new optional options, new fields on returned objects.
- New members of the open sets: `PlanWarningCode`, `MagpiPlanError.code`,
  `PlanAction`, `AnchorVenue`, `Policy` kinds, `MagpiEvent` kinds. Code that
  switches on them must handle a value it does not know.
- New optional members of interfaces you implement (`Strategy`,
  `LiquidityShape`). A new required member is a breaking change.
- Optimisations that keep every output identical. The recorded-pool tests
  pin quotes, plans and rent; an optimisation that changes them is not one.
- Fixes that make behaviour match the documentation. They are listed in the
  changelog, with what to check.

## Removing something

1. Mark it `@deprecated` with what to use instead, in a minor release.
2. Keep it working for at least one further minor release.
3. Remove it only in the next major version.

## What callers can rely on

- Inputs are objects, so new options never shift existing arguments.
- An option the SDK does not know is refused with a `TypeError` that names
  it (and the option probably meant), never ignored. An option added in a
  later release is therefore refused by older versions rather than silently
  dropped.
- Amounts are `bigint` token atoms; prices are human units, quote per base,
  unless `inverse` is set.
- Branch on codes (`error.code`, `warning.code`), never on message text.
- `plan.describe()` returns JSON with a `schemaVersion`; within a schema
  version fields are only added.
- `Planners` and other types the SDK returns are not meant to be
  implemented by callers; they can gain members in a minor release.
