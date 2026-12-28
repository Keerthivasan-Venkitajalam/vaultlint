<div align="center">

# vaultlint

### Every vault looks fine in daylight

Reads the Solidity behind a vault and lights up the line that drains it: ERC-4626, ERC-7540 and Zama fhEVM contracts, in your repository or already deployed.

[![A printed banknote drawn from the address of YieldCore's vault. Under an ultraviolet lamp the two lines that lost $399,000 glow.](site/card.jpg)](https://keerthivasan-venkitajalam.github.io/vaultlint/)

[![npm](https://img.shields.io/npm/v/vaultlint-fhe?style=for-the-badge&logo=npm&label=npm%20vaultlint-fhe&color=CB3837)](https://www.npmjs.com/package/vaultlint-fhe)
[![license](https://img.shields.io/badge/license-MIT-green?style=for-the-badge)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Solidity](https://img.shields.io/badge/Solidity-0.8-363636?style=for-the-badge&logo=solidity&logoColor=white)](https://soliditylang.org)
[![SARIF](https://img.shields.io/badge/SARIF-code%20scanning-6E40C9?style=for-the-badge)](#use)
[![Foundry](https://img.shields.io/badge/Foundry-tests-F05032?style=for-the-badge)](#use)
[![CI](https://img.shields.io/github/actions/workflow/status/Keerthivasan-Venkitajalam/vaultlint/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/Keerthivasan-Venkitajalam/vaultlint/actions/workflows/ci.yml)
[![Ask DeepWiki](https://img.shields.io/badge/Ask-DeepWiki-1F6FEB?style=for-the-badge&logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxwYXRoIGQ9Ik00IDRoMTF2MmgtMTF6TTQgOWgxNnYyaC0xNnpNNCAxNGgxNnYyaC0xNnpNNCAxOWgxMXYyaC0xMXoiLz48L3N2Zz4=&logoColor=white)](https://deepwiki.com/Keerthivasan-Venkitajalam/vaultlint)

**[Hold a deployed vault up to it](https://keerthivasan-venkitajalam.github.io/vaultlint/#check)** • [Playground](https://keerthivasan-venkitajalam.github.io/vaultlint/playground/) • [Backtest](#backtest) • [Rules](#rules) • [Use](#use) • [Verified](#verified) • [Limits](#limits)

</div>

---

Defensive static analysis for **confidential (Zama fhEVM) vaults**, **ERC-4626 vaults** and **ERC-7540 asynchronous vaults**, plus a generator for Foundry property tests. Point it at your own contracts before deployment or in CI; it reports the vault-specific mistakes that general tools such as Slither don't model.

https://github.com/user-attachments/assets/c1af7717-acd8-400f-a57c-894f1f211380

<p align="center"><sub>84 seconds, a lamp, and 28 robbed vaults. Best with sound. Also <a href="https://keerthivasan-venkitajalam.github.io/vaultlint/#film">on the website</a>, with captions.</sub></p>

## Backtest

vaultlint was run on the exact source of 28 vaults that were robbed between 2020 and 2026, and on 22 that were not.

| | caught |
|---|---|
| Hacks the rules had never seen, rules frozen beforehand | **2 of 19** |
| All hacks, with the rules as they are today and the chain read at the block before each | **22 of 28** |
| Live vaults with nothing critical or high | **20 of 22** |

The first line is how well it guesses about something new. The second is how many of these mistakes it would stop from happening again: every rule behind it was written or changed after reading the case. 19 of the 22 are in the code of the contract, one in a contract it asks, and two in what it was set to. The six it misses are in the arithmetic, in another protocol's call, in a setting it cannot judge, or not in the source. Every case, its source, and how the numbers were made: [docs/BACKTEST.md](docs/BACKTEST.md). `npm run backtest` repeats it.

The same contracts, and twelve audits that none of the rules had seen, with three other tools next to it. This was measured with vaultlint 1.4.0, on the source alone:

| | vaultlint 1.4.0 | Slither | Aderyn | Semgrep |
|---|---|---|---|---|
| Hacks that vaultlint's rules had never seen | **2 of 19** | 2 of 19 | 0 of 19 | 2 of 19 |
| All hacks, after its rules had learned from them | **15 of 28** | 2 of 28 | 0 of 28 | 2 of 28 |
| New audit findings, of those a linter could reach | **4 of 23** | 2 of 23 | 1 of 23 | 0 of 23 |
| False alarms per 1,000 lines | 0.5 | 9.0 | 4.9 | **0.4** |

The second line favours vaultlint, whose rules were written after reading those hacks. The two reentrancy hacks that Slither caught, vaultlint missed; one of them it catches now. From the source alone, 1.5.0 catches 19 of the 28, and the audits cannot be used again: some of its new rules come from them. The audits confirmed 136 findings in all, and 113 of them are out of reach of any linter. How it was done, and every verdict: [docs/COMPARISON.md](docs/COMPARISON.md).


## How it works

It compiles your contracts with `solc` (WebAssembly, no install) against your real dependencies and works on the typed AST, so library calls are resolved precisely (e.g. `FHE.sub` from `@fhevm/solidity` however it is imported) rather than matched as text.

vaultlint is defensive by design: it finds flaws, suggests fixes, and tests that mitigations hold. It does not generate exploits, and it does not replace an audit.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/report-dark.png">
  <img alt="vaultlint HTML report: 17 issues to review, severity tiles, and a finding with its highlighted source line" src="docs/report-light.png" width="760">
</picture>

<sub>The HTML report (<code>--format html</code>) for three of the test fixtures. One self-contained file: severity filters, the source line each rule fired on, and how to fix it.</sub>

## Rules

| Rule | Severity | What it catches |
|---|---|---|
| `FHE-DECRYPT-UNVERIFIED` | critical | Cleartexts decoded from calldata without `FHE.checkSignatures` |
| `4626-AUTH` | critical | `withdraw`/`redeem` burn the shares of `owner` without checking that `msg.sender` is the owner or was approved (YieldCore, $399K) |
| `4626-UNPAID` | critical | A public way in mints shares, and nothing on the way takes the assets, such as an inherited `mint()` that still reaches a rewritten `_deposit()` (Meta Pool, $27M of shares) |
| `4626-UNBURNED` | critical | Pays the caller for all their shares and never takes the shares away (Eleven Finance, $4.5M) |
| `7540-AUTH` | critical | ERC-7540 `requestDeposit`/`requestRedeem` take from `owner`, or an async claim pays out a `controller`, without `msg.sender` being that account or an approved operator |
| `7984-SILENT` | critical | A vault pulls ERC-7984 confidential tokens with `confidentialTransferFrom(…, address(this), amount)` and credits `amount` (or drops the result) instead of the returned handle: ERC-7984 transfers move zero rather than revert when the sender lacks funds |
| `FHE-HANDLE-AUTH` | high | Public function takes an encrypted handle and uses it without `FHE.isSenderAllowed` |
| `FHE-ACL-GRANT` | high | `FHE.allow` lets a caller-chosen account read another holder's ciphertext |
| `FHE-BALANCE-DISCLOSED` | high | `FHE.makePubliclyDecryptable` on a per-account balance held in a mapping discloses that holder's balance to everyone |
| `FHE-UNDERFLOW` | high | `FHE.sub` stored without a compare-and-select guard (wraps silently) |
| `FHE-DECRYPT-HANDLES` | high | Decryption proof verified for handles the caller supplies |
| `4626-NAV` | high | The share price counts tokens anyone can send in, valued at a quoted price (Summer.fi, $6.02M) |
| `4626-CALLDATA` | high | Anyone can hand the vault the bytes of a call, and the vault makes it with its own tokens and approvals (sBOLD, $3.43M) |
| `4626-INVERTED` | high | A constant divided by a price, stored as a rate without checking for zero (Resupply, $9.6M) |
| `4626-SPOT` | high | The share price is read from a pool's state at that moment (`get_dy`, `slot0`, `getReserves`, a quoter, …), by the vault or by a contract it asks (Harvest, $33.8M) |
| `4626-LATE-BURN` | high | Pays first, and only then looks up how many shares are left to burn. `nonReentrant` does not stop the receiver from moving them (EFVault, $286K) |
| `4626-SIGNED` | high | A signature covers part of what the caller hands in, and the rest decides where the money goes (Giddy, $1.3M) |
| `4626-DONATION` | high | `totalAssets()` = `asset.balanceOf(address(this))` (donation / inflation attack) |
| `4626-ORACLE` | high | Another vault's live exchange rate (`convertToAssets`, `previewRedeem`, `pricePerShare`, …) used as a price in a pricing context, with no cap or bound in the same function; a donation moves it within one transaction. Also when the rate is worked out by hand (`totalAssets()` over `totalSupply()`) or asked for with a raw call (Cream, $130M) |
| `FHE-OVERFLOW` | medium | Caller-controlled `FHE.add`/`FHE.mul` stored without an overflow guard |
| `FHE-ALLOW-THIS` | medium | Encrypted state written without `FHE.allowThis` |
| `FHE-DECRYPT-REPLAY` | medium | Verified decryption applied without consuming a pending request |
| `4626-SLIPPAGE` | medium | Anyone can make the vault or its strategy trade, and the least it accepts is zero (mooCAKECTX, Dyson). Also a fixed 0 for `minOut` on somebody's way out, when nothing checks the amount afterwards |
| `4626-LATE-YIELD` | medium | New shares are counted before the yield of the past is handed out, so they earn some of it (TokenVault) |
| `4626-OFFSET` | medium | Inherits OpenZeppelin `ERC4626` with `_decimalsOffset() == 0` |
| `4626-ROUNDING` | medium | Conversion rounds in the user's favour (EIP-4626 direction rules) |
| `7540-PREVIEW` | medium | Asynchronous redeem/deposit flow whose `preview*` returns a quote instead of reverting (the spec says MUST revert) |
| `ERC20-UNCHECKED` | medium | `transfer`/`transferFrom`/`approve` return value ignored, unless the source names a token that is known to revert |
| `REENTRANCY` | medium | Value sent before state is updated, no `nonReentrant`. For a vault also through helpers, before the shares are burned, and with tokens that call their receiver; high when it pays in ether |

**Guards are followed across functions.** Each public function is analysed together with its modifiers and the internal/private helpers it calls (up to six calls deep), with each helper parameter bound to the caller's argument. So `require(FHE.isSenderAllowed(h))` in a modifier, `FHE.allowThis(_shares[holder])` in a `_share(msg.sender)` helper, a pending-request flag cleared in `_consume()`, an ownership check in `_authorize(owner)` or a hand-written lock modifier all count. On the `ConfidentialVaultHelpersSafe` and `AsyncVaultSafe` fixtures, whose guards all live in helpers and modifiers, the earlier single-function analysis reported 8 false positives; it now reports none, while still reporting every planted flaw.

The fhEVM rules target the current `@fhevm/solidity` API (v0.13), where decryption means `FHE.makePubliclyDecryptable` followed by an off-chain decryption that a contract verifies with `FHE.checkSignatures(handles, cleartexts, proof)`. That is why replay and handle-substitution are checked at the verification site rather than in an oracle callback.

The dollar amounts are what each mistake cost once; the details are in [the backtest](docs/BACKTEST.md).

`vaultlint rules` prints the list. `vaultlint explain 4626-AUTH` says what a rule means, what it has cost, and shows the code before and after. The tests compile every one of those snippets: the rule reports the first and not the second.

## Use

```bash
npm install -g vaultlint-fhe        # or: npx --package vaultlint-fhe vaultlint …
cd my-vault && vaultlint            # check the Foundry or Hardhat project in this folder
```

It reads `foundry.toml`, `remappings.txt` and `hardhat.config.*` (as text, nothing in them is run) and finds the contracts, the libraries and the compiler version by itself. Tests, scripts, mocks and libraries are left out, and it says how many. Solidity 0.8 is read with the compiler that comes along; for older code the official build is downloaded once and checked against its published hash.

```bash
vaultlint audit src/Vault.sol                                 # one file; folders and "src/**/*Vault.sol" work too
vaultlint audit --address 0x317aA10528Ff675eF4C358ea6a5B7B5494325733   # a deployed vault, from its verified source
vaultlint audit --format html --out report.html               # a page to read and share
vaultlint audit --sarif ci.sarif --html report.html --markdown summary.md   # several reports, one compile
vaultlint audit --fix                                         # apply the suggested fixes, then report what is left
vaultlint audit --watch                                       # check again whenever a file changes
vaultlint explain 4626-NAV
```

Formats: `text` (default), `compact` (one line per finding, for editors and grep), `github` (notes on pull request lines), `json`, `sarif` (GitHub code scanning, IDEs), `html` (one self-contained file with no external requests; light and dark; works offline and prints cleanly) and `markdown` (a table for job summaries or pull request comments).

| Exit code | |
|---|---|
| 0 | nothing at or above `--fail-on` (default `high`) |
| 1 | findings at or above it |
| 2 | something could not be checked: a missing library, a compiler error, a wrong option |

One file that does not compile does not hide the others: they are checked, and the run still ends with 2.

### In a team's repository

**Start from today.** `vaultlint audit --write-baseline` writes the findings you have now to `vaultlint-baseline.json`. Commit it, and from then on only new findings are reported. An entry names the flagged code and not its line number, so it survives edits elsewhere in the file and comes back when that line changes. Add a `"reason"` to an entry and it is kept.

**Check what changed.** `--changed` checks the files with uncommitted changes, `--changed-since origin/main` everything since the branch left `main`. Both include the files that import a changed one, because a new base contract can open a hole in the vault that inherits it. This shortens the report. It shortens the wait only when the change is in a small group of files (see below), because a file is always checked together with everything connected to it, as in a full run.

**Agree on rules.** `vaultlint.json`, next to `foundry.toml` or at the top of the repository. Every setting is optional:

```json
{
  "failOn": "high",
  "report": "medium",
  "exclude": ["src/legacy/**"],
  "rules": { "4626-OFFSET": "off", "ERC20-UNCHECKED": "high" },
  "overrides": [{ "files": ["src/strategies/**"], "rules": { "4626-SLIPPAGE": "critical" } }]
}
```

`files` (what to check instead of what the project says), `libs`, `remappings` and `baseline` (another path) can be set as well. A rule or setting with a typo is an error, not a rule that is silently on.

**Large projects.** Results are kept in `~/.cache/vaultlint` and used again for contracts whose files, libraries, compiler and rules are the same (`--no-cache` turns that off). Centrifuge's protocol repository, 198 files, takes 7 to 12 seconds on a busy laptop the first time and half a second when nothing changed. The unit is a group of files that import each other, so a change in the largest group costs about as much as the first run. Up to two compilers work side by side; that saves about a tenth, and more of them (`--jobs`) saved nothing in our measurements.

**Before a commit.** [examples/pre-commit-config.yaml](examples/pre-commit-config.yaml) is a hook for [pre-commit](https://pre-commit.com); with husky or a plain git hook, run `npx --package vaultlint-fhe vaultlint audit --changed`.

### Deployed vaults

`--address` fetches the published source of a contract from [Sourcify](https://sourcify.dev), follows a proxy to its implementation, compiles it with the exact compiler it was deployed with, and checks it. Add `--chain base`, `bsc`, `arbitrum`, … or a chain id for anything that is not on Ethereum mainnet. The [website](https://keerthivasan-venkitajalam.github.io/vaultlint/#check) does the same in the browser, with no server behind it.

It then asks the chain two more things, through public endpoints that need no key:

- **Whom the vault asks.** The strategies, price feeds and markets that its numbers come from are looked up, fetched and followed, so a pool's spot price is found several contracts away. The finding shows the way there.
- **What it is set to.** The asset and its market, price feeds and how old their answers are, who the owner is and which functions they have, whether the code can be replaced, whether an upgrade moved the storage. Each line says what was read. Settings are listed apart from the findings and do not change the exit code.

Yearn's yUSDT, one block before it was robbed in 2023 (shortened):

```text
$ vaultlint audit --address 0x83f798e925BcD4017Eb265844FDDAbb448f1707D --block 17036774
Settings, read at block 17036774 (2023-04-13 05:51 UTC)
  RISK  The vault is for USDT and lets 0xf013…f65f take it (IERC20(token).safeApprove(fulcrum, uint(-1))), but that market is for USDC.
          0x83f798e925bcd4017eb265844fddabb448f1707d token(): 0xdac17f958d2ee523a2206206994597c13d831ec7
          0xf013406a0b1d544238083df0b93ad0d2cbe0f65f loanTokenAddress(): 0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48
```

`--block` reads at an earlier block, `--rpc` uses your own endpoint (it can be given more than once), and `--code-only` leaves the chain alone. If no endpoint answers, the code is still checked and the output says so.

### When it is wrong

A comment on the line, or on the one above it, silences one rule there. It has to say why:

```solidity
// vaultlint-ignore 4626-NAV: only the vault can hold this token
```

### In an editor

`vaultlint lsp` is a language server on stdin and stdout: findings while you type, the suggested fixes as quick fixes, and the explanation of a rule on hover. It uses the same settings and baseline. For Neovim 0.11 and later:

```lua
vim.lsp.config('vaultlint', {
  cmd = { vim.fn.has('win32') == 1 and 'vaultlint.cmd' or 'vaultlint', 'lsp' },
  filetypes = { 'solidity' },
  root_markers = { 'foundry.toml', 'hardhat.config.ts', 'hardhat.config.js' },
})
vim.lsp.enable('vaultlint')
```

Any other editor that can start a language server needs the same command. VS Code cannot without an extension, and there is none yet. This task puts the findings into its Problems panel instead (`.vscode/tasks.json`):

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "vaultlint",
      "type": "shell",
      "command": "npx --package vaultlint-fhe vaultlint audit --watch --format compact",
      "isBackground": true,
      "problemMatcher": {
        "owner": "vaultlint",
        "severity": "warning",
        "fileLocation": ["relative", "${workspaceFolder}"],
        "pattern": { "regexp": "^(.+?):(\\d+): (.+)$", "file": 1, "line": 2, "message": 3 },
        "background": { "activeOnStart": true, "beginsPattern": "^Checking again", "endsPattern": "^Waiting for changes" }
      }
    }
  ]
}
```

### Suggested fixes

Where the repair is mechanical, a finding comes with a patch:

| Rule | Patch |
|---|---|
| 4626-ROUNDING | Swaps the rounding mode to the direction EIP-4626 requires |
| 4626-OFFSET | Adds a `_decimalsOffset()` override (virtual shares) |
| FHE-ALLOW-THIS | Adds `FHE.allowThis(…)` after the assignment |
| FHE-HANDLE-AUTH | Adds `require(FHE.isSenderAllowed(…))` at the top of the function |
| 7540-AUTH | Adds the owner-or-operator check, when the contract keeps an `isOperator` mapping |

Each patch is shown as a diff in the HTML report and as `fixes` in SARIF. In the text report it is marked `fix:`. `--fix` writes the patches into the files, compiles again and reports what is left.

The tests apply every patch to the flawed fixtures with `--fix`: the patched contracts compile, the 7 fixed findings are gone, and no new finding appears. The other rules have no patch, because their right fix is a design decision (where a guard goes, which request a decryption consumes).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/fix-dark.png">
  <img alt="A suggested fix in the HTML report: a diff that adds a _decimalsOffset override to an ERC-4626 vault" src="docs/fix-light.png" width="700">
</picture>

### Website and playground

`npm run build:site` writes [the website](https://keerthivasan-venkitajalam.github.io/vaultlint/) to `build/site`, with the playground in `playground/`. The banknotes on it are drawn by the page: every curve is computed from the contract's address, and `npm run backtest` checks every line of code printed on them against the real source.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/playground-dark.png">
  <img alt="The vaultlint playground: a Solidity editor with markers on flagged lines, and findings with one-click fixes beside it" src="docs/playground-light.png" width="900">
</picture>

`npm run build:playground` writes `build/playground.html`: an editor with live findings, line markers and **Apply fix** buttons. The real Solidity compiler runs inside the page, with every OpenZeppelin and fhEVM source, so contracts that import them just work. It is one 9 MB file that makes no network requests: open it from disk, or put it on any static host. Your code never leaves the page.

It takes a single file, so contracts that import your own other files need the command line. Checks take under a second for ERC-4626 vaults and a few seconds for fhEVM ones.

### GitHub Action

```yaml
permissions:
  contents: read
  security-events: write   # to show findings on pull requests
steps:
  - uses: actions/checkout@v7
    with:
      submodules: recursive   # or: npm ci, so that imports resolve
  - uses: Keerthivasan-Venkitajalam/vaultlint@v1.5.0
    with:
      only-changed: true      # on pull requests; everything on other events
```

The whole file: [examples/vaultlint.yml](examples/vaultlint.yml). Without further settings the Action checks every Foundry and Hardhat project in the repository, with its `vaultlint.json` and baseline.

| Input | Default | |
|---|---|---|
| `files` | the projects | files, folders or patterns, separated by spaces |
| `fail-on` | `high` | fail the job at this severity and up |
| `only-changed` | `false` | on pull requests, only the files that changed and the files that import them |
| `upload-sarif` | `true` | show findings through code scanning |
| `annotations` | `auto` | notes on the lines without code scanning; `auto` turns them on when `upload-sarif` is off. GitHub shows ten errors and ten warnings per step |
| `html-report` | `true` | attach the HTML report to the run as `vaultlint-report` |
| `include`, `version` | | more library folders, and the version from npm |

`action.yml` runs the published npm package once and uses every report it writes: SARIF for code scanning, a Markdown table for the run's summary page, the HTML report as an artifact and the text report in the log. The package is [`vaultlint-fhe` on npm](https://www.npmjs.com/package/vaultlint-fhe) (72 kB, one bundled file plus `solc`), published by the release workflow with a provenance statement.

### Property tests for your vault

```bash
vaultlint invariants --vault MyVault --import ../src/MyVault.sol --out test/MyVault.properties.t.sol
forge test --match-contract MyVaultPropertiesTest
```

For an **ERC-7540 asynchronous-redeem vault**, add `--async` and say how your vault deploys and fulfils requests (fulfilment is not part of the standard):

```bash
vaultlint invariants --async --vault MyAsyncVault --import ../src/MyAsyncVault.sol   --deploy "new MyAsyncVault(asset_, address(this))" --fulfill "v.fulfillRedeem(controller, assets);"   --out test/MyAsyncVault.async.t.sol
```

That suite checks what ERC-7540 requires: a stranger cannot request a redemption of someone else's shares or claim someone else's fulfilled request; an approved operator can request for its controller and approval is per controller; requested shares leave the owner and show as pending; the controller claims exactly what was fulfilled and the claim is consumed; `previewRedeem` reverts.

The generated ERC-4626 suite has invariants (solvency, `totalAssets` backed by holdings) driven by a handler that deposits, mints, withdraws, redeems and **donates**; fuzzed properties that start from a vault with another depositor and yield (so a share is not worth exactly one asset; from an empty 1:1 vault rounding mistakes are invisible): no deposit/redeem or mint/redeem profit, **withdraw and mint round against the user** (EIP-4626), `previewDeposit` is a lower bound; and an inflation-attack regression test asserting a depositor loses at most `--max-loss-bps` (default 1%) after an attacker's 1-wei deposit plus donation.

## Verified

`npm test` (182 tests, one of which needs forge):

- The fixtures compile with solc 0.8.37 against the real `@fhevm/solidity` 0.13 and OpenZeppelin 5 sources.
- `fixtures/ConfidentialVaultFlawed.sol`, `PlainVaultFlawed`, `AsyncVaultFlawed`, `ConfidentialTokenVaultFlawed` and `VaultCollateralOracleFlawed` contain planted flaws, `HackedPatterns.sol` and `HackedAcross.sol` have the mistakes behind real losses cut down to their shape, and `CheckedElsewhere.sol` and `AuditLessons.sol` have what real projects and audit reports showed to be a false alarm, or missing; the tool reports exactly the planted ones, on the right lines.
- The corrected versions (`ConfidentialVaultSafe.sol`, `PlainVaultSafe`, `AsyncVaultSafe`, `ConfidentialTokenVaultSafe`, `VaultCollateralOracleSafe` with a rate capped at 1% growth per update) and `ConfidentialVaultHelpersSafe.sol` (guards factored into modifiers and helpers) produce **zero** findings, and so does a deposit router that reads `previewDeposit` only for a slippage check.
- Following and settings are tested on a mocked chain and a mocked Sourcify; no test uses the network.
- Every rule fires at least once; SARIF output is well-formed; the CLI's exit codes work.
- **The generated Foundry suites are run with forge 1.8.5** (when it is installed in `.tools/foundry/` or on the PATH): on `PlainVaultFlawed` exactly two tests fail, the inflation-attack test (the victim keeps 66.7% of their deposit) and the withdraw-rounding property (fuzzing finds withdrawals that burn one unit of shares too few); on `PlainVaultSafe` every test and invariant passes.

- **The generated ERC-7540 suites are run with forge too:** on `AsyncVaultFlawed` exactly four properties fail, each with a counterexample (stranger requests, stranger claims, operator approval leaking across controllers, non-reverting preview); on `AsyncVaultSafe` all six pass (256 fuzz runs each).

A note on the ERC-4626 suite: the first version of the suite started its fuzz tests from an empty vault, where one share equals one asset, and so it did **not** catch the rounding flaw. Running it under forge exposed the gap; the properties now seed the vault at an uneven share price and test EIP-4626's rounding rules directly.

To get forge on Windows: download `foundry_v*_win32_amd64.zip` from the [Foundry releases](https://github.com/foundry-rs/foundry/releases), check its `.sha256`, and extract it to `.tools/foundry/`. Then `.tools/foundry/forge.exe test` runs the suites in `forge-test/` (see `foundry.toml`).

- **Projects:** the project reader, the baseline, `--changed`, `--watch` and the language server are tested on throwaway Foundry and Hardhat projects, in a folder with a space in its name, on Windows as well. A scripted client talks to the language server, applies its quick fixes and closes it. The Action's script runs against a shallow clone of a merge commit, as a runner has it.
- **Packaging:** `npm pack` gives a 103 kB package; installed into an empty folder, `npx --package vaultlint-fhe vaultlint` reports the flawed fixtures (exit 1, valid SARIF 2.1.0) and passes the safe one (exit 0).

## Limits

- Heuristic static analysis. Guards in modifiers and internal helpers are followed (six calls deep); guards in external calls or behind function pointers are not, and invariants enforced in other contracts can still produce false positives. With files alone, another contract is followed only when the source says which one it is; `--address` asks the chain. A contract without published Solidity source ends the trail, and the output names it. Treat findings as review prompts, not proofs.
- The ERC-7540 rules recognise the standard signatures (`requestRedeem(shares, controller, owner)`, claims with a `controller` parameter). The ownership check is recognised as a comparison with `msg.sender`, an `isOperator[account][msg.sender]`-style lookup, or `_spendAllowance(owner, msg.sender, …)`. The ERC-7540 property suite assumes the vault is its own share token and covers asynchronous redemption (one request per controller, request id 0); asynchronous deposits are not yet covered by generated tests.
- For confidential vaults, the generated property tests read plaintext balances; adapt the balance reads to decrypt through your fhEVM test harness (e.g. forge-fhevm's cleartext mode). Only the plaintext ERC-4626 suites have been run under forge here.
- `7984-SILENT` recognises deposits pulled with `confidentialTransferFrom(from, address(this), amount)` on any contract-typed callee and checks encrypted state written later in the same function; credits made in a separate callback (`onConfidentialTransferReceived`) are not followed. `4626-ORACLE` only looks at functions or contracts whose names suggest pricing (price, value, collateral, oracle, rate, borrow, liquidate, …), and treats any comparison or `min`/`max` on the rate in the same function as a bound.
- `--changed` follows imports. A change inside a library's own working copy (a dirty submodule) is not seen, a new submodule commit is.
- With files alone it reads code, not configuration. `--address` also reads settings, but only the kinds listed above, as they are at one block: it says nothing about a setting it cannot judge. A stolen key is out of its reach. Vyper contracts are not read at all.
- No symbolic execution or economic simulation.
- `npm audit` reports an advisory in `tmp`, which `solc` depends on. vaultlint only calls `solc.compile` and never reaches `tmp`; it goes away when solc updates it.

## Contributing, security and conduct

- **Contributing:** see [CONTRIBUTING.md](CONTRIBUTING.md). `npm run check` runs every check CI runs; commits are signed off (DCO).
- **Security:** report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Releases carry build provenance attestations; CI actions are pinned to commit SHAs; CodeQL, OpenSSF Scorecard, dependency review and Dependabot run on the repository.
- **Conduct:** [Contributor Covenant 2.1](CODE_OF_CONDUCT.md).
- **Changes:** [CHANGELOG.md](CHANGELOG.md).

## Licence

MIT. Dependencies keep their own licences (`@fhevm/solidity`: BSD-3-Clause-Clear, dev only; solc: GPL-3.0 via solc-js, invoked as a tool).
