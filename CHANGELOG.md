# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.1] - 2026-12-15

### Changed
- Published to npm by the release workflow through trusted publishing, with a provenance statement that links the package to this repository and commit.

## [1.3.0] - 2026-12-13

### Changed
- Published on npm as `vaultlint-fhe` (the name `vaultlint` belongs to an unrelated package). The command is still `vaultlint`.

### Added
- Playground (`npm run build:playground`): one offline page with a Solidity editor, the real compiler in a Web Worker, OpenZeppelin and fhEVM sources, live findings, line markers, one-click fixes with undo, and the full HTML report. A test checks that it finds exactly what the command line finds.
- Suggested fixes for 4626-ROUNDING, 4626-OFFSET, FHE-ALLOW-THIS, FHE-HANDLE-AUTH and 7540-AUTH: a diff in the HTML report, `fixes` in SARIF, a `fix:` line in text, and `--fix` to apply them and re-audit. Tested by applying them to the flawed fixtures: they compile, the fixed findings are gone, and nothing new appears.
- HTML report (`--format html`): one self-contained page with a verdict, severity counts that filter the list, each finding's source lines with the flagged line highlighted, why it matters and how to fix it, and every rule marked fired or passed. Light and dark, prints cleanly, makes no network requests.
- Markdown summary (`--format markdown`) for job summaries and pull request comments.
- `--sarif`, `--html` and `--markdown` write extra reports from the same run, so CI compiles once.
- The GitHub Action writes the Markdown table to the run's summary and attaches the HTML report as the `vaultlint-report` artifact (`html-report` input).

### Changed
- fhEVM contracts are checked about twice as fast: the compiler no longer writes out the 9 MB syntax tree of the fhEVM library. Findings are identical (tested against the full trees on every fixture).

### Fixed
- Contracts that call the fhEVM library on the value (`using FHE for euint64; balance.sub(x)`) crashed the analysis. Both styles, and renamed imports, are now understood by every rule.
- `action.yml` was not valid YAML (an unquoted `: ` in the `upload-sarif` description), so GitHub could not load the action.
- SARIF output pointed `informationUri` at github.com instead of this repository, and `package.json` had no repository link (npm needs it to show the README's screenshots).

## [1.2.0] - 2026-10-15

### Added
- `7984-SILENT` (critical): ERC-7984 confidential-token deposits credited with the requested amount instead of the amount `confidentialTransferFrom` returns. ERC-7984 transfers move zero instead of reverting when the sender lacks funds (see OpenZeppelin's Token Operations FHE audit).
- `4626-ORACLE` (high): a vault's live exchange rate (`convertToAssets`, `previewRedeem`, `pricePerShare`, …) used as a price without a cap or bound (see OpenZeppelin, "ERC-4626 tokens in DeFi: exchange rate manipulation risks").
- Fixtures for both rules, with corrected versions and a slippage-check router that must not be reported.

### Fixed
- SARIF output reported the tool version as 0.1.0; it now carries the real version.

## [1.1.0] - 2026-10-15

### Added
- ERC-7540 rules: `7540-AUTH` (critical; requests and claims acting for another account without authorisation) and `7540-PREVIEW` (asynchronous flows whose previews do not revert).
- Guards are followed across functions: modifiers and internal/private helpers up to three calls deep, with argument binding; custom reentrancy-lock modifiers are recognised.
- `vaultlint invariants --async`: Foundry property suites for ERC-7540 asynchronous-redeem vaults.
- Biome lint and format, coverage gates, CycloneDX SBOM, CI on Node 20/22/24, CodeQL, OpenSSF Scorecard, Dependabot, npm release with trusted publishing and provenance.

### Fixed
- Eight false positives on correctly guarded code whose checks live in modifiers or helpers.

## [1.0.0] - 2026-10-14

### Added
- First release: fhEVM and ERC-4626 rules on the typed solc AST, SARIF output, GitHub Action, ERC-4626 Foundry property-suite generator.

[Unreleased]: ../../compare/v1.2.0...HEAD
[1.2.0]: ../../compare/v1.1.0...v1.2.0
[1.1.0]: ../../compare/v1.0.0...v1.1.0
[1.0.0]: ../../releases/tag/v1.0.0
