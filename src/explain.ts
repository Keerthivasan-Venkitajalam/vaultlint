// `vaultlint explain RULE`: what a rule is about, a loss it stands for, and the code before and after.
// The losses are cases of docs/BACKTEST.md. Every snippet is compiled and checked by tests/explain.test.ts.
import { RULES, type Severity } from './detectors';

export interface Explanation {
  /** A loss with this cause, where the backtest has one. */
  hack?: { text: string; url: string };
  read: string;
  flawed: string;
  fixed: string;
}

const EIP4626 = 'https://eips.ethereum.org/EIPS/eip-4626';
const EIP7540 = 'https://eips.ethereum.org/EIPS/eip-7540';
const ZAMA = 'https://docs.zama.org/protocol/solidity-guides/confidential-smart-contracts';
const INFLATION = 'https://docs.openzeppelin.com/contracts/5.x/erc4626';

export const EXPLAIN: Record<string, Explanation> = {
  '4626-AUTH': {
    hack: {
      text: "YieldCore, 28 April 2026, $399K. withdraw() and redeem() never asked whether the caller may spend the owner's shares.",
      url: 'https://www.darknavy.org/web3/exploits/yieldcore-rwavault-unauthorized-withdrawal/',
    },
    read: EIP4626,
    flawed: `function withdraw(uint256 assets, address receiver, address owner) public override returns (uint256 shares) {
    shares = previewWithdraw(assets);
    _burn(owner, shares);
    IERC20(asset()).safeTransfer(receiver, assets);
}`,
    fixed: `function withdraw(uint256 assets, address receiver, address owner) public override returns (uint256 shares) {
    shares = previewWithdraw(assets);
    if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);
    _burn(owner, shares);
    IERC20(asset()).safeTransfer(receiver, assets);
}`,
  },
  '4626-UNPAID': {
    hack: {
      text: 'Meta Pool, 17 June 2025, $27M of shares minted, $25K taken. mint() was still open and led to a _deposit() that never collects the assets.',
      url: 'https://www.coindesk.com/business/2025/06/17/liquid-staking-protocol-meta-pool-suffers-usd27m-exploit',
    },
    read: EIP4626,
    flawed: `// deposit() collects first and then comes here. The inherited mint() comes here too.
function _deposit(address, address receiver, uint256 assets, uint256 shares) internal override {
    held += assets;
    _mint(receiver, shares);
}`,
    fixed: `function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
    IERC20(asset()).safeTransferFrom(caller, address(this), assets);
    held += assets;
    _mint(receiver, shares);
}`,
  },
  '4626-UNBURNED': {
    hack: {
      text: 'Eleven Finance, 22 June 2021, $4.5M. emergencyBurn() paid out every share and burned none.',
      url: 'https://peckshield.medium.com/eleven-finance-incident-root-cause-analysis-123b5675fa76',
    },
    read: EIP4626,
    flawed: `function emergencyExit() external {
    uint256 mine = balanceOf(msg.sender);
    IERC20(asset()).safeTransfer(msg.sender, mine);
}`,
    fixed: `function emergencyExit() external {
    uint256 mine = balanceOf(msg.sender);
    _burn(msg.sender, mine);
    IERC20(asset()).safeTransfer(msg.sender, mine);
}`,
  },
  '4626-CALLDATA': {
    hack: {
      text: 'sBOLD, 18 November 2026, $3.43M. Anyone could call swap() and write the order it ran, with the rights of the vault.',
      url: 'https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-11/sBOLD_exp.sol',
    },
    read: 'https://docs.soliditylang.org/en/latest/security-considerations.html#authorized-proxies',
    flawed: `function rebalance(bytes calldata order) external {
    (bool ok,) = adapter.call(order);
    require(ok, "trade failed");
}`,
    fixed: `function rebalance(bytes calldata order) external {
    require(msg.sender == keeper, "not the keeper");
    (bool ok,) = adapter.call(order);
    require(ok, "trade failed");
}`,
  },
  '4626-NAV': {
    hack: {
      text: "Summer.fi, 6 July 2026, $6.02M. A strategy's value came from vault shares that anyone could donate.",
      url: 'https://gist.github.com/halaprix/52bd5e32b35be100dc40ba30539e4169',
    },
    read: INFLATION,
    flawed: `function totalAssets() public view override returns (uint256) {
    return held + feed.getQuote(IERC20(collateral).balanceOf(address(this)), collateral);
}`,
    fixed: `// collateralHeld changes only when the vault itself buys or sells.
function totalAssets() public view override returns (uint256) {
    return held + feed.getQuote(collateralHeld, collateral);
}`,
  },
  '4626-DONATION': {
    read: INFLATION,
    flawed: `function totalAssets() public view override returns (uint256) {
    return IERC20(asset()).balanceOf(address(this));
}`,
    fixed: `// held grows in _deposit and shrinks in _withdraw. A stray transfer changes nothing.
function totalAssets() public view override returns (uint256) {
    return held;
}`,
  },
  '4626-SPOT': {
    read: 'https://developers.uniswap.org/docs/protocols/v2/concepts/oracles',
    flawed: `function totalAssets() public view override returns (uint256) {
    return pool.calc_withdraw_one_coin(lpHeld, 0);
}`,
    fixed: `// An independent price, not the pool's own answer for this very moment.
function totalAssets() public view override returns (uint256) {
    return feed.getQuote(lpHeld, lpToken);
}`,
  },
  '4626-ORACLE': {
    hack: {
      text: "Cream Finance, 27 October 2021, $130M. Collateral was priced at the vault's own pricePerShare(), which a donation doubled.",
      url: 'https://medium.com/immunefi/hack-analysis-cream-finance-oct-2021-fc222d913fc5',
    },
    read: 'https://www.openzeppelin.com/news/erc-4626-tokens-in-defi-exchange-rate-manipulation-risks',
    flawed: `function price() external view returns (uint256) {
    return vault.convertToAssets(1e18);
}`,
    fixed: `// At most 1% more per update, and read from storage.
function updateRate() external {
    require(block.timestamp >= updatedAt + 1 hours, "too soon");
    rate = Math.min(vault.convertToAssets(1e18), (rate * 101) / 100);
    updatedAt = block.timestamp;
}

function price() external view returns (uint256) {
    return rate;
}`,
  },
  '4626-INVERTED': {
    hack: {
      text: 'Resupply, 26 June 2025, $9.6M. 1e36 divided by an inflated price became zero, and a zero rate passes every solvency check.',
      url: 'https://mirror.xyz/0x521CB9b35514E9c8a8a929C890bf1489F63B2C84/ygJ1kh6satW9l_NDBM47V87CfaQbn2q0tWy_rtp76OI',
    },
    read: 'https://docs.soliditylang.org/en/latest/types.html#division',
    flawed: `function updateExchangeRate() external {
    rate = 1e36 / oracle.getPrices(collateral);
}`,
    fixed: `function updateExchangeRate() external {
    uint256 next = 1e36 / oracle.getPrices(collateral);
    require(next > 0, "price too high");
    rate = next;
}`,
  },
  '4626-LATE-BURN': {
    hack: {
      text: 'EFVault, 9 August 2023, $286K. Ether went out first; the receiver moved the shares to another account, and what was left of them was burned.',
      url: 'https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2023-08/EarningFram_exp.sol',
    },
    read: 'https://docs.soliditylang.org/en/latest/security-considerations.html#reentrancy',
    flawed: `// nonReentrant covers withdraw(), not transfer(): the receiver can move the shares while it is being paid.
function withdraw(uint256 assets) external nonReentrant returns (uint256 shares) {
    shares = previewWithdraw(assets);
    payable(msg.sender).sendValue(assets);
    if (balanceOf(msg.sender) < shares) shares = balanceOf(msg.sender);
    _burn(msg.sender, shares);
}`,
    fixed: `function withdraw(uint256 assets) external nonReentrant returns (uint256 shares) {
    shares = previewWithdraw(assets);
    _burn(msg.sender, shares);
    payable(msg.sender).sendValue(assets);
}`,
  },
  '4626-SIGNED': {
    hack: {
      text: 'Giddy, 23 April 2026, $1.3M. The signature covered the call data of each swap, not its router or token. An old signature was sent again with other ones.',
      url: 'https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2026-04/giddyvaultv3_compound_auth_exp.sol',
    },
    read: 'https://eips.ethereum.org/EIPS/eip-712',
    flawed: `function compound(Swap calldata swap, bytes calldata signature) external {
    bytes32 hash = keccak256(abi.encode(address(this), nonce++, swap.data));
    require(hash.recover(signature) == keeper, "signature");
    IERC20(swap.token).forceApprove(swap.router, swap.amount);
    swap.router.functionCall(swap.data);
}`,
    fixed: `function compound(Swap calldata swap, bytes calldata signature) external {
    bytes32 hash = keccak256(abi.encode(address(this), nonce++, swap));
    require(hash.recover(signature) == keeper, "signature");
    IERC20(swap.token).forceApprove(swap.router, swap.amount);
    swap.router.functionCall(swap.data);
}`,
  },
  '4626-LATE-YIELD': {
    hack: {
      text: 'TokenVault, 20 June 2025, $3.2K. Shares bought a moment ago were counted before the yield of the past was handed out, and got a part of it.',
      url: 'https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2025-06/TokenVault_exp.sol',
    },
    read: 'https://www.rareskills.io/post/staking-algorithm',
    flawed: `function stake(uint256 amount) external {
    totalStaked += amount;
    staked[msg.sender] += amount;
    rewardPerShare += ((block.timestamp - updatedAt) * rewardRate * 1e18) / totalStaked;
    updatedAt = block.timestamp;
    paid[msg.sender] += (amount * rewardPerShare) / 1e18;
    IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
}`,
    fixed: `function stake(uint256 amount) external {
    if (totalStaked > 0) rewardPerShare += ((block.timestamp - updatedAt) * rewardRate * 1e18) / totalStaked;
    updatedAt = block.timestamp;
    totalStaked += amount;
    staked[msg.sender] += amount;
    paid[msg.sender] += (amount * rewardPerShare) / 1e18;
    IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
}`,
  },
  '4626-SLIPPAGE': {
    hack: {
      text: 'Beefy, mooCAKECTX, 7 November 2022, $140K. Anyone could call harvest(), and it swapped with a minimum of zero.',
      url: 'https://github.com/SunWeb3Sec/DeFiHackLabs/blob/main/src/test/2022-11/MooCAKECTX_exp.sol',
    },
    read: 'https://developers.uniswap.org/docs/protocols/v3/guides/swapping/single-hop-swapping',
    flawed: `function harvest(uint256 amount) external {
    router.swapExactTokensForTokens(amount, 0, route, address(this), block.timestamp);
}`,
    fixed: `function harvest(uint256 amount) external {
    uint256 least = (feed.getQuote(amount, route[0]) * 99) / 100;
    router.swapExactTokensForTokens(amount, least, route, address(this), block.timestamp);
}`,
  },
  '4626-OFFSET': {
    read: INFLATION,
    flawed: `contract Vault is ERC4626 {
    constructor(IERC20 asset_) ERC20("Vault", "VLT") ERC4626(asset_) {}
}`,
    fixed: `contract Vault is ERC4626 {
    constructor(IERC20 asset_) ERC20("Vault", "VLT") ERC4626(asset_) {}

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}`,
  },
  '4626-ROUNDING': {
    read: `${EIP4626}#security-considerations`,
    flawed: `function previewWithdraw(uint256 assets) public view override returns (uint256) {
    return _convertToShares(assets, Math.Rounding.Floor);
}`,
    fixed: `function previewWithdraw(uint256 assets) public view override returns (uint256) {
    return _convertToShares(assets, Math.Rounding.Ceil);
}`,
  },
  '7540-AUTH': {
    read: `${EIP7540}#security-considerations`,
    flawed: `function requestRedeem(uint256 shares, address controller, address owner) external returns (uint256) {
    _transfer(owner, address(this), shares);
    pendingRedeem[controller] += shares;
    return 0;
}`,
    fixed: `function requestRedeem(uint256 shares, address controller, address owner) external returns (uint256) {
    require(owner == msg.sender || isOperator[owner][msg.sender], "not operator");
    _transfer(owner, address(this), shares);
    pendingRedeem[controller] += shares;
    return 0;
}`,
  },
  '7540-PREVIEW': {
    read: EIP7540,
    flawed: `function previewRedeem(uint256 shares) external view returns (uint256) {
    return (shares * totalManaged) / totalSupply();
}`,
    fixed: `function previewRedeem(uint256) external pure returns (uint256) {
    revert("asynchronous");
}`,
  },
  '7984-SILENT': {
    read: 'https://docs.openzeppelin.com/confidential-contracts/token',
    flawed: `function deposit(externalEuint64 input, bytes calldata proof) external {
    euint64 amount = FHE.fromExternal(input, proof);
    FHE.allowTransient(amount, address(token));
    token.confidentialTransferFrom(msg.sender, address(this), amount);
    _credit(msg.sender, amount);
}`,
    fixed: `function deposit(externalEuint64 input, bytes calldata proof) external {
    euint64 amount = FHE.fromExternal(input, proof);
    FHE.allowTransient(amount, address(token));
    euint64 sent = token.confidentialTransferFrom(msg.sender, address(this), amount);
    _credit(msg.sender, sent);
}`,
  },
  'FHE-HANDLE-AUTH': {
    read: `${ZAMA}/acl`,
    flawed: `function give(address to, euint64 amount) external {
    _move(msg.sender, to, amount);
}`,
    fixed: `function give(address to, euint64 amount) external {
    require(FHE.isSenderAllowed(amount), "not your ciphertext");
    _move(msg.sender, to, amount);
}`,
  },
  'FHE-ALLOW-THIS': {
    read: `${ZAMA}/acl`,
    flawed: `function open() external {
    shares[msg.sender] = FHE.asEuint64(0);
}`,
    fixed: `function open() external {
    shares[msg.sender] = FHE.asEuint64(0);
    FHE.allowThis(shares[msg.sender]);
}`,
  },
  'FHE-ACL-GRANT': {
    read: `${ZAMA}/acl`,
    flawed: `function grantView(address holder, address viewer) external {
    FHE.allow(shares[holder], viewer);
}`,
    fixed: `function grantView(address viewer) external {
    FHE.allow(shares[msg.sender], viewer);
}`,
  },
  'FHE-BALANCE-DISCLOSED': {
    read: `${ZAMA}/public-decryption`,
    flawed: `function reveal(address holder) external {
    FHE.makePubliclyDecryptable(shares[holder]);
}`,
    fixed: `// The holder can read it, and nobody else.
function reveal() external {
    FHE.allow(shares[msg.sender], msg.sender);
}`,
  },
  'FHE-UNDERFLOW': {
    read: `${ZAMA}/operations`,
    flawed: `function burn(uint64 amount) external {
    shares[msg.sender] = FHE.sub(shares[msg.sender], FHE.asEuint64(amount));
    FHE.allowThis(shares[msg.sender]);
}`,
    fixed: `function burn(uint64 amount) external {
    euint64 asked = FHE.asEuint64(amount);
    euint64 burned = FHE.select(FHE.le(asked, shares[msg.sender]), asked, FHE.asEuint64(0));
    shares[msg.sender] = FHE.sub(shares[msg.sender], burned);
    FHE.allowThis(shares[msg.sender]);
}`,
  },
  'FHE-OVERFLOW': {
    read: `${ZAMA}/operations`,
    flawed: `function add(externalEuint64 input, bytes calldata proof) external {
    euint64 amount = FHE.fromExternal(input, proof);
    shares[msg.sender] = FHE.add(shares[msg.sender], amount);
    FHE.allowThis(shares[msg.sender]);
}`,
    fixed: `function add(externalEuint64 input, bytes calldata proof) external {
    euint64 amount = FHE.fromExternal(input, proof);
    euint64 sum = FHE.add(shares[msg.sender], amount);
    shares[msg.sender] = FHE.select(FHE.ge(sum, shares[msg.sender]), sum, shares[msg.sender]);
    FHE.allowThis(shares[msg.sender]);
}`,
  },
  'FHE-DECRYPT-UNVERIFIED': {
    read: `${ZAMA}/public-decryption`,
    flawed: `function finish(bytes calldata cleartexts) external {
    due[msg.sender] = abi.decode(cleartexts, (uint64));
}`,
    fixed: `function finish(bytes calldata cleartexts, bytes calldata proof) external {
    require(waiting[msg.sender], "nothing requested");
    waiting[msg.sender] = false;
    bytes32[] memory handles = new bytes32[](1);
    handles[0] = FHE.toBytes32(requested[msg.sender]);
    FHE.checkSignatures(handles, cleartexts, proof);
    due[msg.sender] = abi.decode(cleartexts, (uint64));
}`,
  },
  'FHE-DECRYPT-HANDLES': {
    read: `${ZAMA}/public-decryption`,
    flawed: `function finish(bytes32[] calldata handles, bytes calldata cleartexts, bytes calldata proof) external {
    require(waiting[msg.sender], "nothing requested");
    waiting[msg.sender] = false;
    FHE.checkSignatures(handles, cleartexts, proof);
    due[msg.sender] = abi.decode(cleartexts, (uint64));
}`,
    fixed: `function finish(bytes calldata cleartexts, bytes calldata proof) external {
    require(waiting[msg.sender], "nothing requested");
    waiting[msg.sender] = false;
    bytes32[] memory handles = new bytes32[](1);
    handles[0] = FHE.toBytes32(requested[msg.sender]);
    FHE.checkSignatures(handles, cleartexts, proof);
    due[msg.sender] = abi.decode(cleartexts, (uint64));
}`,
  },
  'FHE-DECRYPT-REPLAY': {
    read: `${ZAMA}/public-decryption`,
    flawed: `function finish(bytes calldata cleartexts, bytes calldata proof) external {
    bytes32[] memory handles = new bytes32[](1);
    handles[0] = FHE.toBytes32(requested[msg.sender]);
    FHE.checkSignatures(handles, cleartexts, proof);
    due[msg.sender] += abi.decode(cleartexts, (uint64));
}`,
    fixed: `function finish(bytes calldata cleartexts, bytes calldata proof) external {
    require(waiting[msg.sender], "nothing requested");
    waiting[msg.sender] = false;
    bytes32[] memory handles = new bytes32[](1);
    handles[0] = FHE.toBytes32(requested[msg.sender]);
    FHE.checkSignatures(handles, cleartexts, proof);
    due[msg.sender] += abi.decode(cleartexts, (uint64));
}`,
  },
  'ERC20-UNCHECKED': {
    read: 'https://github.com/d-xo/weird-erc20',
    flawed: `function fund(uint256 amount) external {
    token.transferFrom(msg.sender, address(this), amount);
}`,
    fixed: `function fund(uint256 amount) external {
    token.safeTransferFrom(msg.sender, address(this), amount);
}`,
  },
  REENTRANCY: {
    read: 'https://docs.soliditylang.org/en/latest/security-considerations.html#reentrancy',
    flawed: `function claim() external {
    (bool sent,) = msg.sender.call{value: due[msg.sender]}("");
    require(sent, "not sent");
    due[msg.sender] = 0;
}`,
    fixed: `function claim() external {
    uint256 amount = due[msg.sender];
    due[msg.sender] = 0;
    (bool sent,) = msg.sender.call{value: amount}("");
    require(sent, "not sent");
}`,
  },
};

const wrap = (text: string, width = 96) =>
  text.split(' ').reduce((out, word) => {
    const line = out.slice(out.lastIndexOf('\n') + 1);
    return `${out}${!out ? '' : line.length + word.length + 1 > width ? '\n' : ' '}${word}`;
  }, '');
const indent = (text: string) => text.replace(/^(?=.)/gm, '    ');

/** The closest rule to a mistyped name. */
export function closest(name: string, among = RULES.map((r) => r.id)): string | undefined {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    let previous = 0;
    for (let i = 1; i <= a.length; i++)
      row = row.map((up, j) => {
        previous = j ? Math.min(previous + 1, up + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i;
        return previous;
      });
    return row[b.length];
  };
  const want = name.toUpperCase();
  const [best] = among
    .map((id) => ({ id, d: id.toUpperCase().includes(want) && want.length > 3 ? 0 : distance(want, id.toUpperCase()) }))
    .sort((a, b) => a.d - b.d);
  return best && best.d <= Math.max(2, best.id.length / 3) ? best.id : undefined;
}

export function explainText(id: string): string | undefined {
  const rule = RULES.find((r) => r.id === id.toUpperCase());
  if (!rule) return undefined;
  const more = EXPLAIN[rule.id];
  return [
    `${rule.id}  ${rule.severity}`,
    rule.title,
    '',
    wrap(rule.help),
    ...(more?.hack ? ['', wrap(`What it cost: ${more.hack.text}`), more.hack.url] : []),
    ...(more ? ['', 'Flawed:', '', indent(more.flawed), '', 'Fixed:', '', indent(more.fixed), '', `Read more: ${more.read}`] : []),
    '',
    `When it is wrong, say why on the line above: // vaultlint-ignore ${rule.id}: the reason`,
    '',
  ].join('\n');
}

/** The same for a page that renders Markdown: GitHub's code scanning, or a hover in an editor. */
export function explainMarkdown(id: string): string | undefined {
  const rule = RULES.find((r) => r.id === id);
  if (!rule) return undefined;
  const more = EXPLAIN[id];
  const block = (code: string) => `\`\`\`solidity\n${code}\n\`\`\``;
  return [
    rule.help,
    ...(more?.hack ? [`**What it cost:** ${more.hack.text} [Details](${more.hack.url})`] : []),
    ...(more ? [`**Flawed**\n\n${block(more.flawed)}`, `**Fixed**\n\n${block(more.fixed)}`, `[Read more](${more.read})`] : []),
  ].join('\n\n');
}

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];
