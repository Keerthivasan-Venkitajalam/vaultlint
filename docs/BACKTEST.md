# Backtest

vaultlint, run on the exact source of vaults that were robbed, and on vaults that were not.

| | caught |
|---|---|
| Hacks the rules had never seen, rules frozen beforehand | **2 of 19** |
| All hacks, with the rules as they are today and the chain read at the block before each hack | **22 of 28** |
| Live vaults with nothing critical or high | **20 of 22** |

The first line is the one to judge a new vault by. The second line says how many of these mistakes vaultlint would stop from happening again.

## What counts

A case is a contract that takes an asset, gives out shares and says what a share is worth, and that lost money because shares could be made, priced or cashed the wrong way; or a market that trusted such a price and lost money because of it. Its source has to be public and in Solidity.

"Caught" means a finding on the line, or in the function, that caused the loss. A finding somewhere else in the same contract does not count, and neither does one in the right function for the wrong reason. Where the fault was in a strategy or a price feed, that contract is the one that is checked.

- **2025 and 2026:** picked from public reports and the 367 incident files that [DeFiHackLabs](https://github.com/SunWeb3Sec/DeFiHackLabs) has for those years.
- **2020 to 2024:** picked by a script, [`backtest/select.mts`](../backtest/select.mts). It goes through 966 DeFiHackLabs incidents (4,600 addresses) and keeps every contract that Sourcify has the source of and whose ABI looks like a share vault. That left 33 contracts. Each was then read by hand: some were the same incident twice, some were tools in an attack and not its victim (Yearn's yUSD in the Cream attack, for one), and some lost money for reasons that have nothing to do with shares (Penpie, Spectra, Market.xyz).

This is every case we found, not every case there is.

## How the two numbers were made

1. The rules were written with nine of these hacks in hand ("in hand" in the table). They caught six and half of a seventh. That says little: they were written for them.
2. The rules were frozen, at commit `35c07fe`.
3. Nineteen more hacks were collected and run. **The frozen rules caught two:** Cream (2021, $130M, the largest one here) and Edel (2026).
4. The seventeen misses were read. Four rules came out of them (`4626-UNBURNED`, `4626-CALLDATA`, `4626-SLIPPAGE`, `4626-SPOT`), and `4626-ORACLE` learned to recognise a rate that is worked out by hand or asked for with a raw call. That brings six more, and completes the half. There are no unseen hacks left to test these four on, so nobody knows yet how they do on new ones.
5. After that, vaultlint learned to follow a vault into the contracts it asks for its numbers, and to read what a vault is set to. That, and three rules about order and signatures, brings the last seven: Harvest, both EFVault hacks, Yearn yUSDT, Zunami, TokenVault and Giddy. **All seven were written with the case open on the desk.** They say what vaultlint knows today, and nothing about how it does on something new. The number for that is still 2 of 19.
6. The reports of public audit contests then showed four kinds of false alarm, which are fewer now, and two mistakes that vaultlint did not look for and now does: a payout before the books, and a fixed zero for the least amount to receive. These are learned as well. They changed no result on this page.

Where the 22 come from:

| | hacks |
|---|---|
| the code of the contract alone | 19 |
| the contracts it asks, found through the chain (Zunami) | 1 |
| a setting, read from the chain (Yearn yUSDT, EFVault the first time) | 2 |

For 24 of the 28 the chain is read at the last block before the attack (the `block` in [`backtest/cases.json`](../backtest/cases.json)): whom the vault asked, what it was set to, and which version of the code a proxy ran. Public endpoints that need no key still have that state. For Yearn yDAI, Resupply and Summer.fi we found no exact block, so it is the last one of the day before. The other four are checked by their code alone, which has the cause in all four: Lodestar (no public endpoint we found keeps its state), Venus (its oracle is taken from GitHub), Meta Pool and YieldCore (the contract at the listed address holds no shares itself).

Both runs can be repeated:

```bash
npm run backtest                        # today: 22 of 28
npm run backtest -- --code              # the code alone, no chain: 19 of 28
git checkout 35c07fe -- src
npm run backtest -- --frozen            # the frozen rules: 8 of 28, 2 of the 19 unseen
git checkout HEAD -- src
```

The sources come from [Sourcify](https://sourcify.dev), GitHub and unpkg, and are kept in `build/backtest`, together with every answer of the chain. The run fails when a result differs from the table below, and when a line of code quoted on the website or in the film is not in the source it is said to come from.

## The hacks

"Frozen" is what the frozen rules said, "today" is the rule that marks the cause now.

| date | vault | lost | contract | what went wrong | frozen | today |
|---|---|---|---|---|---|---|
| 2020-10-26 | [Harvest Finance](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2020-10/HarvestFinance_exp.sol) | $33.8M | [`0xd55ada…`](https://etherscan.io/address/0xd55ada00494d96ce1029c201425249f9dfd216cc) | The strategy valued itself with calc_withdraw_one_coin(), asked through a second contract. A flash loan moved the pool. | no | `4626-SPOT` |
| 2021-02-04 | [Yearn, yDAI](https://github.com/yearn/yearn-security/blob/master/disclosures/2021-02-04.md) | $11M | [`0x9c211B…`](https://etherscan.io/address/0x9c211BFa6DC329C5E757A223Fb72F5481D676DC1) | Deposits went into Curve at a price an attacker had just moved, inside a slippage limit that was too loose. | no | no |
| 2021-05-08 | [Value DeFi, vSafe WBNB](https://inspexco.medium.com/value-defis-invalid-share-calculation-exploit-in-depth-analysis-1c8f97c1416e) | $3.8M | [`0xD4BBF4…`](https://bscscan.com/address/0xD4BBF439d3EAb5155Ca7c0537E583088fB4CFCe8) | Shares were priced from Alpaca's balance in the middle of Alpaca's own call. | no | no |
| 2021-06-22 | [Eleven Finance](https://peckshield.medium.com/eleven-finance-incident-root-cause-analysis-123b5675fa76) | $4.5M | [`0x27DD6E…`](https://bscscan.com/address/0x27DD6E51BF715cFc0e2fe96Af26fC9DED89e4BE8) | emergencyBurn() paid out every share and burned none. | no | `4626-UNBURNED` |
| 2021-10-27 | [Cream Finance, yUSD](https://medium.com/immunefi/hack-analysis-cream-finance-oct-2021-fc222d913fc5) | $130M | [`0x338eee…`](https://etherscan.io/address/0x338eee1f7b89ce6272f302bdc4b952c13b221f1d) | Collateral was priced at the vault's own pricePerShare(), which a donation doubled. | yes | `4626-ORACLE` |
| 2022-11-07 | [Beefy, mooCAKECTX](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2022-11/MooCAKECTX_exp.sol) | $140K | [`0xC2562D…`](https://bscscan.com/address/0xC2562DD7E4CAeE53DF0f9cD7d4dDDAa53bcD3D9b) | Anyone could call harvest(), and it swapped with a minimum of zero. | no | `4626-SLIPPAGE` |
| 2022-12-10 | [Lodestar, plvGLP](https://blog.lodestarfinance.io/post-mortem-summary-13f5fe0bb336) | $5.8M | [`0xba46f8…`](https://arbiscan.io/address/0xba46f854a5b099fcea178c6e7ed047baffece5ac) | Collateral was priced at totalAssets over totalSupply, which a donation moved. | no | `4626-ORACLE` |
| 2023-02-24 | [EFVault, first time](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2023-02/EFVault_exp.sol) | $5.1M | [`0x80cB73…`](https://etherscan.io/address/0x80cB73074A6965F60DF59BF8fA3CE398Ffa2702c) | An upgrade shifted the storage layout, and one variable was read as another. | no | setting: storage layout |
| 2023-04-13 | [Yearn, yUSDT](https://www.theblock.co/post/226134/exploit-involving-aave-v1-and-yearn-estimated-to-be-around-10-million-peckshield) | $11.6M | [`0x83f798…`](https://etherscan.io/address/0x83f798e925BcD4017Eb265844FDDAbb448f1707D) | The vault was pointed at the wrong token when it was deployed, three years earlier. | no | setting: market |
| 2023-04-28 | [0VIX, vGHST](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2023-04/0vix_exp.sol) | $2M | [`0x738fe8…`](https://polygonscan.com/address/0x738fe8a918d5e43b705fc5127450e2300f7b08ab) | Collateral was priced at vGHST's own exchange rate, which a donation moved. | no | `4626-ORACLE` |
| 2023-08-09 | [EFVault, second time](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2023-08/EarningFram_exp.sol) | $286K | [`0x863e57…`](https://etherscan.io/address/0x863e572b215fd67c855d973f870266cf827aea5e) | Ether went out before the shares were counted, and the receiver called back in. | no | `4626-LATE-BURN` |
| 2023-08-13 | [Zunami, UZD](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2023-08/Zunami_exp.sol) | $2M | [`0xb40b66…`](https://etherscan.io/address/0xb40b6608b2743e691c9b54ddbdee7bf03cd79f1c) | The value of a share came from SushiSwap's getAmountsOut(), which a flash loan moved, several contracts away. | no | `4626-SPOT` |
| 2024-03-06 | [ALP vault](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2024-03/ALP_exp.sol) | $10K | [`0x1EaBb7…`](https://bscscan.com/address/0x1EaBb7B90fac3B4143c551a02B41e741f7457EfA) | _swap() was public and ran any order the caller wrote. | no | `4626-CALLDATA` |
| 2024-06-17 | [Dyson Money](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2024-06/Dyson_money_exp.sol) | 52 BNB | [`0xaFF18b…`](https://bscscan.com/address/0xaFF18b43Dfb44d9b56C2B88e8569b3B0880C2a56) | Anyone could call harvest(), and it swapped with a minimum of zero. | no | `4626-SLIPPAGE` |
| 2025-02-27 | [Venus, wUSDM market](https://community.venus.io/t/post-mortem-wusdm-donation-attack-on-venus-zksync/5004) | $716K | [`6254078`](https://github.com/VenusProtocol/oracle/blob/62540788eaca09ff9143aa40add6988f28167313/contracts/oracles/ERC4626Oracle.sol) | Collateral was priced at the vault's own exchange rate, which a donation moved within one transaction. | in hand | `4626-ORACLE` |
| 2025-06-17 | [Meta Pool, mpETH](https://www.coindesk.com/business/2025/06/17/liquid-staking-protocol-meta-pool-suffers-usd27m-exploit) | $25K | [`0x374748…`](https://etherscan.io/address/0x3747484567119592ff6841df399cf679955a111a) | mint() was still open and led to a _deposit() that never collects the assets. | in hand | `4626-UNPAID` |
| 2025-06-20 | [TokenVault](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2025-06/TokenVault_exp.sol) | $3.2K | [`0x5b68Ef…`](https://bscscan.com/address/0x5b68EfE78D9951a8C347A5Dc807998c40934CD14) | Shares bought a moment ago already earned dividends from the same transaction. | no | `4626-LATE-YIELD` |
| 2025-06-26 | [Resupply](https://mirror.xyz/0x521CB9b35514E9c8a8a929C890bf1489F63B2C84/ygJ1kh6satW9l_NDBM47V87CfaQbn2q0tWy_rtp76OI) | $9.6M | [`0x6e90c8…`](https://etherscan.io/address/0x6e90c85a495d54c6d7E1f3400FEF1f6e59f86bd6) | 1e36 divided by an inflated price became zero, and a zero rate passes every solvency check. | in hand | `4626-INVERTED` |
| 2025-07-16 | [StrategyLlamaLendConvex](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2025-07/StrategyLlamaLendConvex_exp.sol) | $563 | [`0xD37791…`](https://etherscan.io/address/0xD377919FA87120584B21279a491F82D5265A139c) | The strategy's reported value could be moved around its own report. | in hand | no |
| 2026-01-20 | [Makina](https://www.quillaudits.com/blog/hack-analysis/makina-4m-hack-explained) | $5.1M | [`0x06147e…`](https://etherscan.io/address/0x06147e073b854521c7b778280e7d7dbafb2d4898) | Positions were valued from a Curve pool's balances through a script supplied at run time. A flash loan moved the pool. | no | no |
| 2026-04-23 | [Giddy, GiddyVaultV3](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-04/giddyvaultv3_compound_auth_exp.sol) | $1.3M | [`0x5f0ad3…`](https://etherscan.io/address/0x5f0ad32c00641d1d2bb628ff341e0d4bb4494318) | The signature on a swap covered only part of the swap. The rest could be rewritten. | no | `4626-SIGNED` |
| 2026-04-25 | [Singularity, dynBaseUSDCv3](https://www.darknavy.org/web3/exploits/singularity-fi-dynbaseusdcv3-oracle-share-inflation/) | $413K | [`0x73B8c1…`](https://basescan.org/address/0x73B8c192bFc323C3eA224c88219d55DfC319E89f) | The oracle was set up with a pool fee that has no pools, so most of the vault was worth nothing. That is configuration, not code. | in hand | no |
| 2026-04-28 | [YieldCore, RWAVault](https://www.darknavy.org/web3/exploits/yieldcore-rwavault-unauthorized-withdrawal/) | $399K | [`0x317aA1…`](https://etherscan.io/address/0x317aA10528Ff675eF4C358ea6a5B7B5494325733) | withdraw() and redeem() never asked whether the caller may spend the owner's shares. | in hand | `4626-AUTH` |
| 2026-06-29 | [Vault4626](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-06/Vault4626_exp.sol) | 13.5 WETH | [`0xD08579…`](https://basescan.org/address/0xD08579102fc28355C5839019b730Ce58F84E6a4d) | totalAssets() counted WETH anyone could send in, at a quoted price. | in hand | `4626-NAV` |
| 2026-07-01 | [Edel, xStock market](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-07/edel-xstock_exp.sol) | $204K | [`0x4c2c9d…`](https://etherscan.io/address/0x4c2c9df4559d80e0a7aa3c7f281704a7992f4ce2) | The price feed multiplied the stock price by the wrapper's own convertToAssets(), which a donation moved. | yes | `4626-ORACLE` |
| 2026-07-06 | [Summer.fi, Term strategy](https://gist.github.com/halaprix/52bd5e32b35be100dc40ba30539e4169) | $6.02M | [`0xfD8993…`](https://etherscan.io/address/0xfD899321B1FD8d75e255119766D9097C98568519) | The strategy's value came from vault shares anyone could donate. A retired strategy left active made it profitable. | in hand | `4626-NAV` |
| 2026-10-06 | [Set Protocol, rebalancing sets](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-10/SetProtocol_exp.sol) | 13.2 ETH | [`0x54e837…`](https://etherscan.io/address/0x54e8371C1EC43e58fB53D4ef4eD463C17Ba8a6bE) | Anyone could trigger a fee calculation that rounded the backing of every share up. Two sets were hit. | no | no |
| 2026-11-18 | [sBOLD](https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-11/sBOLD_exp.sol) | $3.43M | [`0x50Bd66…`](https://etherscan.io/address/0x50Bd66D59911F5e086Ec87aE43C811e0D059DD11) | Anyone could call swap() and write the order it ran. That lifted the share price, and afterwards took back the money that had lifted it. | in hand | `4626-CALLDATA`, `4626-NAV` |

- **Harvest Finance:** The converter it asked has no published source at its address. The strategy's own source creates it (`new PriceConvertor()`), and that is how it is followed.
- **EFVault, first time:** About a hundred blocks before the attack, an upgrade moved `maxDeposit` from slot 204 to 206. Slot 204 has been read as `assetDecimal` since.
- **Yearn, yUSDT:** `fulcrum` was set to a market for USDC in a vault for USDT.
- **Zunami, UZD:** 16 contracts are read to get there. The price that was moved is in `MIMCurveStakeDao`.
- **Value DeFi, vSafe WBNB:** 5,346 BNB. Reports differ on the total.
- **Lodestar, plvGLP:** Reports range from $4M to $7M.
- **EFVault, second time:** The frozen rules gave a false alarm here (4626-UNPAID on a restricted mint). It is gone now.
- **Meta Pool, mpETH:** $27M of shares were minted; there was little to swap them for.

### Why six are missed

- **It is in the middle of another protocol's call:** Value DeFi priced its shares from Alpaca's balance while Alpaca was still working. The vault has a lock and pays nothing out at that point, so the rule about payouts before the books does not see it, and should not.
- **It is a setting that vaultlint does not know how to judge:** Singularity asked for a pool fee that has no pools. Its vault also has no published source at the address.
- **It is not in the source:** Makina (a script supplied with the call).
- **It is a mistake in the arithmetic or the idea, and no rule covers it:** Set Protocol, Yearn yDAI, LlamaLend Convex.

### Could not be read

| date | vault | lost | why |
|---|---|---|---|
| 2025-11-10 | DRLVaultV3 | $100K | source not on Sourcify |
| 2026-03-02 | LlamaLend, sDOLA market | $240K | the oracle is written in Vyper |
| 2026-04-20 | Thetanuts, covered calls | 0.15 WBTC | source not on Sourcify |
| 2026-06-15 | Thetanuts, index vault | $105K | source not on Sourcify |
| 2026-09-09 | Enso | 5.6 ETH | source not on Sourcify |
| 2026-09-16 | Flamincome | $346K | the contract that values the strategy has no public source |
| 2026-12-25 | DadUSDC | $4.4K | source not verified |

## The live vaults

Vaults that hold or held real money and, as far as we know, were never robbed. 31,792 lines.

| vault | solc | lines | critical or high |
|---|---|---|---|
| [Dinero apxETH](https://etherscan.io/address/0x9Ba021B0a9b958B5E75cE9f6dff97C7eE52cb3E6) | 0.8.19 | 845 | none |
| [Puffer pufETH](https://etherscan.io/address/0xD9A442856C234a39a81a089C06451EBAa4306a72) | 0.8.28 | 1,142 | none |
| [Sky sDAI](https://etherscan.io/address/0x83F20F44975D03b1b09e64809B757c47f942BEeA) | 0.8.17 | 421 | none |
| [Inverse sDOLA](https://etherscan.io/address/0xb45ad160634c528Cc3D2926d9807104FA3157305) | 0.8.21 | 231 | none |
| [Frax sfrxETH](https://etherscan.io/address/0xac3E018457B222d93114458476f3E3416Abbe38F) | 0.8.16 | 102 | none |
| [Morpho Steakhouse USDC](https://etherscan.io/address/0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB) | 0.8.21 | 1,399 | none |
| [Resolv stUSR](https://etherscan.io/address/0x6c8984bc7DBBeDAf4F6b2FD766f16eBB7d10AAb4) | 0.8.25 | 682 | none |
| [Ethena sUSDe](https://etherscan.io/address/0x9D39A5DE30e57443BfF2A8307A4256c8797A3497) | 0.8.19 | 598 | none |
| [Sky sUSDS](https://etherscan.io/address/0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD) | 0.8.21 | 484 | none |
| [Lido wstETH](https://etherscan.io/address/0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0) | 0.6.12 | 1,135 | none |
| [Paxos wUSDL](https://etherscan.io/address/0x7751E2F4b8ae93EF6B79d86419d42FE3295A4559) | 0.8.17 | 6,052 | none |
| [Mountain wUSDM](https://etherscan.io/address/0x57F5E098CaD7A3D1Eed53991D4d66C45C9AF7812) | 0.8.18 | 205 | none |
| [Yearn TokenizedStrategy](https://etherscan.io/address/0xBB51273D6c746910C7C06fe718f30c936170feD0) | 0.8.18 | 3,348 | none |
| [Aladdin aCRV](https://etherscan.io/address/0x2b95A1Dcc3D405535f9ed33c219ab38E8d7e0884) | 0.7.6 | 1,340 | none |
| [Morpho-Compound supply vault](https://etherscan.io/address/0xaA768b85eC827cCc36D882c1814bcd27ec4A8593) | 0.8.13 | 443 | none |
| [Morpho-Aave supply vault](https://etherscan.io/address/0x9dc7094530cB1bcf5442c3b9389ee386738A190c) | 0.8.13 | 321 | none |
| [mStable 3Crv Convex vault](https://etherscan.io/address/0x87Ed92648fAE3b3930577c92c8A247b127ED8949) | 0.8.17 | 3,760 | none |
| [mStable meta vault](https://etherscan.io/address/0x9614a4C61E45575b56c7e0251f63DCDe797d93C5) | 0.8.17 | 2,268 | `4626-DONATION` |
| [Sommelier Cellar](https://etherscan.io/address/0x4986fD36b6b16f49b43282Ee2e24C5cF90ed166d) | 0.8.16 | 3,259 | `4626-NAV` |
| [Superform Aave V3 vault](https://optimistic.etherscan.io/address/0xe4c2A17f38FEA3Dcb3bb59CEB0aC0267416806e2) | 0.8.14 | 1,376 | none |
| [Superform Venus vault](https://bscscan.com/address/0x889447dFab0611F714a12306cB66392EC38d2211) | 0.8.14 | 1,131 | none |
| [Superform Aave V2 vault](https://polygonscan.com/address/0x4A7CfE3ccE6E88479206Fefd7b4dcD738971e723) | 0.8.14 | 1,250 | none |

Following the contracts they ask and reading their settings, all at one block per chain of 28 December 2026, added no critical or high finding and no setting marked as a risk. Not everything could be followed: 4 contracts have no published Solidity source or do not compile here.

Both findings are true statements about the code: the mStable meta vault (since shut down) values itself by its raw balance, and Sommelier's Cellar counts whatever positions it holds at a quoted price. Neither has cost anybody anything that we know of.

These vaults were also used while the rules were being written, to find false alarms. So the 20 of 22 is a number the rules were tuned on, like the 22 of 28.
