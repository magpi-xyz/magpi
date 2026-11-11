# Community contributions

This folder is where new strategies, shapes and analytics start. It is part
of the repository, not of the published package, so an idea can be shared,
reviewed and improved here before anyone depends on it.

```
contrib/
  strategies/<name>/   a Strategy
  shapes/<name>/       a LiquidityShape
  analytics/<name>/    a read-only view
```

Each contribution is one folder with:

- `index.ts`: the code. It imports the SDK only through its public entry
  (`../../../src/index.js`), exactly as an outside user would.
- `README.md`: what it does, who wrote it, and its configuration.
- `<name>.test.ts`: tests that run offline (`tests/support` has the helpers).

`npm run check` type-checks and tests everything here, and checks that each
folder has all three files and imports only the public entry.

## Graduation

A contribution moves into the package (`src/strategies`, `src/shapes` or
`src/analytics`) when it is generally useful, its configuration has no
default that suits only one market, and a maintainer agrees to keep it working.
From then on it is covered by the compatibility policy in `docs/stability.md`.

Nothing here is a recommendation. A strategy that has made money for its
author is still an example for everyone else.
