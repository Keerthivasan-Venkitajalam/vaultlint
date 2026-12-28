# Comparison

vaultlint next to Slither, Aderyn and Semgrep, on the same contracts.

**Measured with vaultlint 1.4.0.** "Today" on this page means that version. Version 1.5.0 learned from what it missed here and from its false alarms, so it cannot be scored on these audits again; what it does on the 28 hacks is in [the backtest](BACKTEST.md).

| | vaultlint | Slither | Aderyn | Semgrep |
|---|---|---|---|---|
| Hacks that vaultlint's rules had never seen | **2 of 19** | 2 of 19 | 0 of 19 | 2 of 19 |
| All hacks, after its rules had learned from them | **15 of 28** | 2 of 28 | 0 of 28 | 2 of 28 |
| Audit findings nobody had shown it, of those a linter could reach | **4 of 23** | 2 of 23 | 1 of 23 | 0 of 23 |
| Alerts per robbed vault, high and medium | 1.6 | 10.3 | 4.2 | 1.5 |
| Alerts per live vault, high and medium | 1.2 | 9.4 | 2.0 | 1.2 |
| False alarms per 1,000 lines | 0.5 | 9.0 | 4.9 | **0.4** |

Three things to know before reading it:

- **The second line favours vaultlint.** Its rules were written after reading these hacks. On the nineteen it had not seen, it did no better than Slither or Semgrep. The first line is the fair one.
- **The numbers are small.** 4 of 23 could as well be one in twenty or two in five.
- **None of them replaces an audit.** The twelve audits below confirmed 136 findings. 113 of them are out of reach of any linter, and vaultlint saw 4.

What vaultlint has for it today is not that it finds more in code it has never seen. It is that it knows the mistakes vaults were robbed through, and says little else. The others look at every kind of contract; run them too.

## Rules, written down first

This page was started, and the rules below committed, before any of the other tools was run.

**Hacked and live vaults.** The 28 hacked and 22 live vaults of [the backtest](BACKTEST.md). For every hack, the functions that caused the loss and the reason are written in [`backtest/compare/judging.json`](../backtest/compare/judging.json), with what counts as catching it. The other tools run with all their detectors switched on, and for Semgrep with the `solidity/security` rules from [Decurity](https://github.com/Decurity/semgrep-smart-contracts).

**Unseen contracts.** Audit contests, picked by [`backtest/contests/select.mts`](../backtest/contests/select.mts): the newest twelve public contests of Sherlock and Code4rena that have a share vault in scope, a public report, and that compile. Every confirmed high and medium finding of those reports is sorted before any tool is run on that code:

- **claimed:** the kind of mistake one of vaultlint's rules says it looks for.
- **reachable:** a mistake that shows in the code of one contract and what it is made of, that a linter could have a rule for, and vaultlint has none.
- **out of reach:** needs to know what the contract is meant to do, what other contracts do, or how a market behaves.

A tool finds a finding when an alert of any severity points into a function the report blames, for the reason the report gives.

**False alarms.** Every high or medium alert of vaultlint on those contracts is read. For the other tools, 40 drawn at random with a fixed seed, or all of them if there are fewer.

One thing was changed after the results were in, in Semgrep's favour: its rule `missing-assignment` takes every `error Name();` for a statement that does nothing. It made nine in ten of Semgrep's alerts on the contests and is left out of all counts.

## The hacks

Seventeen of the 28 were caught by at least one tool.

| hack | vaultlint, today | Slither | Semgrep |
|---|---|---|---|
| Value DeFi, vSafe WBNB | **missed** | `reentrancy-balance` | |
| EFVault, second time | **missed** | `reentrancy-no-eth` | |
| Beefy, mooCAKECTX | `4626-SLIPPAGE` | | `no-slippage-check` |
| ALP vault | `4626-CALLDATA` | | `arbitrary-low-level-call` |
| Eleven Finance | `4626-UNBURNED` | | |
| Cream Finance, yUSD (unseen) | `4626-ORACLE` | | |
| Lodestar, plvGLP | `4626-ORACLE` | | |
| 0VIX, vGHST | `4626-ORACLE` | | |
| Dyson Money | `4626-SLIPPAGE` | | |
| Venus, wUSDM market | `4626-ORACLE` | | |
| Meta Pool, mpETH | `4626-UNPAID` | | |
| Resupply | `4626-INVERTED` | | |
| YieldCore, RWAVault | `4626-AUTH` | | |
| Vault4626 | `4626-NAV` | | |
| Edel, xStock market (unseen) | `4626-ORACLE` | | |
| Summer.fi, Term strategy | `4626-NAV` | | |
| sBOLD | `4626-CALLDATA`, `4626-NAV` | | |

Aderyn caught none. Nobody caught Harvest, Yearn yDAI, EFVault the first time, Yearn yUSDT, Zunami, TokenVault, StrategyLlamaLendConvex, Makina, Giddy, Singularity and Set Protocol.

- **Where vaultlint loses.** Value DeFi and EFVault were reentrancy. vaultlint has no rule for it, and Slither does.
- **Only two of the fifteen were caught blind.** Cream and Edel, marked "unseen", were caught by rules frozen before those hacks were read. The other thirteen were in hand when their rule was written, or became one.
- **Semgrep's rules also come from hacks.** Decurity writes them after real incidents, so its two may not be blind either. Slither's and Aderyn's detectors are general.
- **Close is not enough.** An alert in the right function about something else does not count. Those are listed, with the reason, in [`backtest/compare/verdicts.json`](../backtest/compare/verdicts.json). In ALP, the project had switched off Slither's note about a low-level call on the line that was robbed.

## The audits

These are the newest twelve that fit the rule, in order, and all twelve compiled. Every contest that was looked at, and why it was taken or not, is in [`looked-at.txt`](../backtest/contests/looked-at.txt). One newer contest, Olas, was passed over as having no vault while one of its 41 files could not be read. The code was read at the commit that was audited: 55,560 lines.

| contest | commit | lines | findings | claimed | reachable | out of reach |
|---|---|---|---|---|---|---|
| [Monetrix](https://code4rena.com/reports/2026-04-monetrix) | `3d94be13` | 2,479 | 1 | 0 | 0 | 1 |
| [SukukFi](https://code4rena.com/reports/2025-11-sukukfi) | `18fe2578` | 5,063 | 4 | 1 | 1 | 2 |
| [Brix Money](https://code4rena.com/reports/2025-11-brix-money) | `c40317bc` | 3,245 | 3 | 0 | 1 | 2 |
| [Cap](https://github.com/sherlock-audit/2025-07-cap-judging) | `2bd34fa3` | 4,452 | 10 | 0 | 1 | 9 |
| [Notional Exponent](https://github.com/sherlock-audit/2025-06-notional-exponent-judging) | `82c87105` | 4,375 | 37 | 3 | 2 | 32 |
| [Pareto](https://github.com/sherlock-audit/2025-04-pareto-contest-judging) | `2737be49` | 1,303 | 2 | 0 | 0 | 2 |
| [Burve](https://github.com/sherlock-audit/2025-04-burve-judging) | `945f30bf` | 6,792 | 15 | 1 | 1 | 13 |
| [Silo Finance](https://code4rena.com/reports/2025-03-silo-finance) | `1732f3e7` | 3,015 | 6 | 0 | 2 | 4 |
| [Liquid Ron](https://code4rena.com/reports/2025-01-liquid-ron) | `fdcba65a` | 731 | 3 | 0 | 2 | 1 |
| [Perennial V2.4](https://github.com/sherlock-audit/2025-01-perennial-v2-4-update-judging) | `2381b47e` | 6,395 | 7 | 0 | 0 | 7 |
| [Peapods](https://github.com/sherlock-audit/2025-01-peapods-finance-judging) | `d28eb19f` | 10,252 | 41 | 1 | 6 | 34 |
| [LoopFi](https://code4rena.com/reports/2024-10-loopfi) | `d6753865` | 7,458 | 7 | 1 | 0 | 6 |
| **all** | | **55,560** | **136** | **7** | **16** | **113** |

Of the seven that vaultlint claims to look for it found four. Of the sixteen it has no rule for, none.

| finding | what is wrong | seen by |
|---|---|---|
| **claimed** | | |
| SukukFi H-01 | `withdraw()` and `redeem()` never ask whether the caller may spend the owner's shares | vaultlint |
| Notional H-2 | the price of a share, used as collateral, counts tokens anyone can send in | vaultlint |
| Burve H-7 | an ERC-4626 vault open to the inflation attack | vaultlint |
| Notional M-13 | `approve()` called directly on tokens such as USDT | vaultlint, Slither, Aderyn |
| Notional H-11 | a redemption that can trade accepts a minimum of zero | nobody |
| LoopFi M-04 | leaves a Pendle pool with a minimum of zero | nobody |
| Peapods H-2 | the first deposit, meant to stop the inflation attack, can be taken out again | nobody |
| **reachable** | | |
| Peapods M-32 | a state variable is used and nothing ever sets it | Slither |
| Notional H-1 | a balance is measured before and after a call the user steers, without a lock | nobody |
| Notional H-6 | a `uint16` counter that anyone can advance stops at 65,535 | nobody |
| Burve H-6 | a return variable is read before anything was written to it | nobody |
| Liquid Ron H-01 | `totalAssets()` leaves out the fees the vault owes | nobody |
| Liquid Ron M-02 | two "is not" checks joined with "or" shut everyone out | nobody |
| SukukFi M-01 | removing a vault needs a balance of exactly zero, and anyone can send in one unit | nobody |
| Silo M-01 | deposits into another vault without asking its `maxDeposit()` | nobody |
| Silo M-03 | `approve(…, 0)` reverts with some tokens | nobody |
| Cap M-9 | `liquidate()` has no parameter for the least the caller accepts | nobody |
| Brix M-02 | the smallest amount accepted is the full amount, which the bridge rounds down | nobody |
| Peapods H-1 | calls a contract the user names and believes its answers | nobody |
| Peapods H-7 | a pool's reserves are read in the caller's order, not the pool's | nobody |
| Peapods M-8 | `convertToShares()` rounds down where the shares needed are asked for | nobody |
| Peapods M-13 | a struct field is read and never written | nobody |
| Peapods M-19 | tests a Chainlink answer for something it can never be | nobody |

All 136, with their class: [`backtest/contests/findings.json`](../backtest/contests/findings.json). Whoever writes rules from this list has seen these contracts, and the next test needs new ones.

## The false alarms

High and medium alerts on the twelve audits, read next to the code. "Worth changing" is not in the report, and a reviewer would still want it changed. A false alarm is one with nothing to change behind it.

| | alerts | read | in the report | worth changing | false alarms |
|---|---|---|---|---|---|
| vaultlint | 47 | 47 | 8 | 10 | 29 |
| Slither | 540 | 40 | 1 | 2 | 37 |
| Aderyn | 274 | 40 | 0 | 0 | 40 |
| Semgrep | 29 | 29 | 0 | 5 | 24 |

Six in ten of vaultlint's alerts were for nothing. Most of those 29 are `ERC20-UNCHECKED` on a token that is fixed in the code and known to revert, such as WETH. It is louder than it should be where it matters, too: of its ten high alerts, three were in the reports and seven were wrong. Every alert and its verdict: [`backtest/contests/verdicts.json`](../backtest/contests/verdicts.json). The ones worth changing are counted there and not named, because these contracts may be in use and the reports do not mention them.

## How each tool was run

| | version | how |
|---|---|---|
| vaultlint | commit `9321e40` (1.4.0) | the bundled compiler from 0.8 on, the exact release below that |
| [Slither](https://github.com/crytic/slither) | 0.11.6 | all detectors, on the output of the exact compiler |
| [Aderyn](https://github.com/Cyfrin/aderyn) | 0.6.8 | all detectors, the exact compiler |
| [Semgrep](https://semgrep.dev) | 1.190.0 | the 80 rules in `solidity/security` of Decurity's collection, at `0c62bf6e` |

- Alerts are counted in the contract's own files only, the same files for every tool. "High" is critical and high in vaultlint, High in Slither and Aderyn, ERROR in Semgrep. "Medium" is medium in vaultlint and Slither and WARNING in Semgrep; Aderyn has no medium. What is below that is not in the tables, but counts as a catch: Aderyn's one finding was a low.
- All four read all 50 vaults and all twelve audits. Comments in the source that switch a check off were left in place.
- Aderyn has been retired by its authors, and its binaries were withdrawn in November 2026. It was built from the released source. Three small changes were needed for Windows, two about file names and one about shutting down, none in a detector.
- Mythril was not run. It explores the bytecode of one contract path by path, and setting that up for 62 targets was not practical here.

One person's judgement is in this: which findings are "claimed", which alerts are "worth changing". All of it is written down in the files linked above, so that it can be checked and argued with.

```bash
npx tsx backtest/compare/run.mts        # the 50 vaults; needs slither, aderyn and semgrep, see tools.mts
npx tsx backtest/contests/run.mts       # the twelve audits
npx tsx backtest/compare/table.mts      # the counts on this page
```

The sources are fetched from Sourcify, GitHub and unpkg when needed and are not in this repository.
