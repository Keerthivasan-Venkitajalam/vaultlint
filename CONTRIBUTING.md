# Contributing to vaultlint

Thanks for helping. This file covers how to set up, what a good change looks like, and how it gets merged.

## Set up

```bash
npm ci
# optional: Foundry (forge) on the PATH or in .tools/foundry/ to run the generated property suites
```

## Before you open a pull request

```bash
npm test             # detectors, SARIF, generated Foundry suites (run with forge when installed)
npm run typecheck
npm run lint
npm run build
```

`npm run check` runs the same checks as CI. Formatting is automatic (`npm run format` / `ruff format .`); please don't hand-format.

Every new rule needs a planted instance in a `fixtures/*Flawed*` contract, a fixed version in a `*Safe*` contract that produces no finding, and a test pinning the finding to its line. vaultlint is defensive: contributions that generate exploits or attack live contracts will not be accepted.

## Pull requests

- One topic per pull request, with a test that fails before your change and passes after it.
- Describe what changed and why in plain words; link the issue it fixes.
- Update `CHANGELOG.md` under **Unreleased** for anything a user would notice.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `chore:` …).
- Sign off every commit (`git commit -s`). By signing off you certify the [Developer Certificate of Origin](https://developercertificate.org/): you wrote the change or have the right to submit it under this project's licence.

## Reporting bugs and asking for features

Use the issue forms. For security problems, do **not** open an issue: see [SECURITY.md](SECURITY.md).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By taking part you agree to it.
