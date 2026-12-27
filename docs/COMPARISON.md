# Comparison

vaultlint next to Slither, Aderyn and Semgrep, on the same contracts.

This page was started before any of the other tools was run. What follows is the rule for judging; the results are added below it.

## Rules, written down first

**Hacked and live vaults.** The 28 hacked and 22 live vaults of [the backtest](BACKTEST.md). For every hack, the functions that caused the loss and the reason are written in [`backtest/compare/judging.json`](../backtest/compare/judging.json), with what counts as catching it. The other tools run with their default detectors, all of them switched on, and for Semgrep with the `solidity/security` rules from [Decurity](https://github.com/Decurity/semgrep-smart-contracts).

**Unseen contracts.** Audit contests, picked by [`backtest/contests/select.mts`](../backtest/contests/select.mts): the newest twelve public contests of Sherlock and Code4rena that have a share vault in scope, a public report, and that compile. Every confirmed high and medium finding of those reports is sorted before any tool is run on that code:

- **claimed:** the kind of mistake one of vaultlint's rules says it looks for.
- **reachable:** a mistake that shows in the code of one contract and what it is made of, that a linter could have a rule for, and vaultlint has none.
- **out of reach:** needs to know what the contract is meant to do, what other contracts do, or how a market behaves.

A tool finds a finding when an alert of any severity points into a function the report blames, for the reason the report gives.

**False alarms.** Every high or medium alert of vaultlint on those contracts is read. For the other tools, 40 drawn at random with a fixed seed, or all of them if there are fewer.
