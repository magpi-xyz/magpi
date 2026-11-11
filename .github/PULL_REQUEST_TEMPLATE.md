## What and why

<!-- What changes for someone using the SDK, and why it is worth it. -->

## Kind of change

- [ ] Fix (behaviour now matches what the docs promise)
- [ ] New feature (additive: nothing existing changes)
- [ ] Optimisation (same results, less cost: tests show identical outputs)
- [ ] New strategy, shape or analytics in `contrib/`
- [ ] Graduates something from `contrib/` into the package
- [ ] Breaking change (needs a maintainer decision and a major version)

## Checklist

- [ ] `npm run check` passes.
- [ ] Public interface changed? `api/*.api.md` is updated (`npm run api:update`) and reviewed against `docs/stability.md`.
- [ ] A user-visible change has a line under "Unreleased" in `CHANGELOG.md`.
- [ ] Flows still plan in one transaction, pay exactly the storage they fill, and refuse with a reason (CONTRIBUTING.md).
- [ ] Nothing private: no keys, endpoints or internal names.
