# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.5.0] - 2026-12-28

The first version on npm since 1.3.1; it includes everything listed under 1.4.0.

### Added
- `audit --address` follows the contracts a vault gets its numbers from (strategies, price feeds, markets), through public endpoints that need no key. A finding in another contract shows the way there.
- `audit --address` reads what a vault is set to and lists it apart from the findings, with the block and every answer it is based on: asset and market, price feeds and their age, owner and what the owner can call, upgradeability, storage moved by an upgrade.
- `--block`, `--rpc` and `--code-only` for `audit --address`.
- The website does the same in the browser: it follows the contracts a vault asks, and shows what it is set to with every question and answer behind it.
- `4626-LATE-BURN` (high): pays out before it looks up how many shares are left to burn (EFVault, August 2023).
- `4626-SIGNED` (high): a signature that covers only part of what the caller hands in (Giddy).
- `4626-LATE-YIELD` (medium): new shares counted before the yield of the past is handed out (TokenVault).
- `REENTRANCY` for vaults: a payout before the shares are burned or the books are updated, also through helpers and with tokens that call their receiver.
- `4626-SLIPPAGE`: a fixed 0 for the least amount to receive, when nothing checks the amount afterwards. Two audit reports had it (Notional Exponent H-11, LoopFi M-04).
- A comparison with Slither, Aderyn and Semgrep ([docs/COMPARISON.md](docs/COMPARISON.md)) on the 50 vaults of the backtest and on twelve audit contests the rules had never seen. Of the 23 confirmed findings there that a linter could reach, vaultlint found 4, Slither 2, Aderyn 1 and Semgrep none.
- `vaultlint` without arguments checks the Foundry or Hardhat project it is started in, or every project below it. It reads `foundry.toml`, `remappings.txt` and `hardhat.config.*`, finds libraries the way forge does (also the ones libraries bring along, and `node_modules` of a workspace), picks the compiler version, and leaves out tests, scripts and mocks.
- Folders and patterns such as `"src/**/*Vault.sol"` work as arguments, in shells that do not expand them too.
- `vaultlint.json`: rules and severities, per path as well, files to exclude, `failOn` and `report`.
- A baseline: `--write-baseline` accepts today's findings, and later runs report only new ones.
- `--changed` and `--changed-since <ref>` check only what differs, and the files that import it.
- `vaultlint explain <rule>`: what a rule means, what it has cost, and the code before and after.
- `vaultlint lsp`: a language server with findings, quick fixes and explanations.
- `--watch`, `--report <severity>`, and the formats `compact` and `github`.
- Results are kept between runs, so a project in which nothing changed is checked in about half a second (`--no-cache` turns that off). Independent parts of a large project are compiled by two compilers side by side (`--jobs`).
- GitHub Action: `files` can be left out, `only-changed` for pull requests, and notes on lines without code scanning. An example workflow and a pre-commit example are in `examples/`.
- SARIF results have fingerprints, so an alert stays the same alert when code above it moves, and rules carry their explanation.

### Changed
- The backtest reads each vault at the block before its hack. The rules catch 22 of the 28 (15 before); the new seven were read before their rules were written. The frozen result is still 2 of 19.
- The cause of the Zunami hack is corrected: the price came from SushiSwap's `getAmountsOut()`, not from Curve.
- A file that does not compile no longer stops the others from being checked. The run still ends with exit code 2 and says what is missing and what to run.
- Text reports show the flagged line, and a summary with files and time goes to stderr.
- Messages about missing libraries, a compiler that is needed and a network that is down say what to do.
- The compiler is loaded only when something has to be compiled: `--version` and `rules` no longer wait for it, and neither does a project in which nothing changed.

### Fixed
- False alarms, each with a test and a flawed twin that still fires:
  - `7540-AUTH` behind a numeric `wards` gate.
  - `FHE-ALLOW-THIS` on chained grants, `FHE-DECRYPT-UNVERIFIED` on module settings, `FHE-DECRYPT-HANDLES` on `handles.checkSignatures(…)`, `FHE-HANDLE-AUTH` in a callback from a known token.
  - `ERC20-UNCHECKED` on NFTs, on wrapped coins, and on tokens the source names that are known to revert.
  - `4626-CALLDATA` in code that runs only by delegatecall in the caller's own proxy.
  - `4626-ORACLE` on a contract of the project's own that counts its assets in a variable.
  - `4626-DONATION` when the virtual shares are added in the share token.
- `--fail-on` with a typo let every run pass. It is an error now, like an unknown `--format` or a `--remap` without a target.
- `vaultlint audit src` stopped with `EISDIR`.
- `--address` without a connection said only "fetch failed".
- The website waited forever when the browser had half a compiler in its cache.
- A compiler that was changed or only half written on disk is downloaded again, instead of failing every run until it was deleted. A cache folder that can't be written to no longer stops the check.

## [1.4.0] - 2026-12-28

### Added
- `vaultlint audit --address 0x… [--chain base]` checks a deployed contract from its verified source on Sourcify: it follows proxies, uses the exact compiler version, and reads the project's own files only.
- A backtest (`npm run backtest`, [docs/BACKTEST.md](docs/BACKTEST.md)): 28 vaults that were robbed between 2020 and 2026 and 22 that were not, on their exact source. The rules catch 15 of the 28 today. Frozen before 19 of them were read, they had caught 2 of those 19.
- Eight rules taken from real losses:
  - `4626-AUTH` (critical): `withdraw`/`redeem` that never ask whether the caller may spend the owner's shares (YieldCore).
  - `4626-UNPAID` (critical): a public way in that mints without collecting the assets (Meta Pool).
  - `4626-UNBURNED` (critical): an exit that pays for shares and leaves them in place (Eleven Finance).
  - `4626-NAV` (high): a share price that counts tokens anyone can send in, at a quoted price (Summer.fi, sBOLD, Vault4626).
  - `4626-CALLDATA` (high): a public function that runs a call its caller wrote (sBOLD, ALP).
  - `4626-SPOT` (high): a share price read from a pool's state at that moment.
  - `4626-INVERTED` (high): a rate that becomes zero when the price is large enough (Resupply).
  - `4626-SLIPPAGE` (medium): a trade anyone can trigger, with a minimum of zero (mooCAKECTX, Dyson).
- `FHE-BALANCE-DISCLOSED` (high): `FHE.makePubliclyDecryptable` on a per-account balance.
- `// vaultlint-ignore RULE: reason` silences one rule on one line.
- A website (`npm run build:site`) that checks any deployed vault in the browser. The playground moved to `/playground/`.

### Changed
- `4626-ORACLE` also sees a rate worked out by hand (`totalAssets()` over `totalSupply()`) and one asked for with a raw call, and looks at price feeds (`latestRoundData`).
- Overridden functions, `super` calls and libraries are followed, and rules about a whole vault look at the contract that is deployed.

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

[Unreleased]: ../../compare/v1.5.0...HEAD
[1.5.0]: ../../compare/v1.3.1...v1.5.0
[1.4.0]: ../../compare/v1.3.1...9321e40
[1.3.1]: ../../compare/v1.3.0...v1.3.1
[1.3.0]: ../../compare/v1.2.0...v1.3.0
[1.2.0]: ../../compare/v1.1.0...v1.2.0
[1.1.0]: ../../compare/v1.0.0...v1.1.0
[1.0.0]: ../../releases/tag/v1.0.0
