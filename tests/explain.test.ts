import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bundled } from '../src/compile';
import { compileSources } from '../src/compile-core';
import { audit, RULES } from '../src/detectors';
import { closest, EXPLAIN, explainMarkdown, explainText } from '../src/explain';

// What the snippets leave out: imports, state, and the rest of a vault without other mistakes.
const PLAIN = `
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
interface IFeed { function getQuote(uint256 amount, address token) external view returns (uint256); }
interface IPool { function calc_withdraw_one_coin(uint256 amount, int128 i) external view returns (uint256); }
interface IOracle { function getPrices(address token) external view returns (uint256); }
interface IRouter { function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external; }
`;
const VAULT = (body: string, offset = 'function _decimalsOffset() internal pure override returns (uint8) { return 6; }') => `${PLAIN}
contract Example is ERC4626 {
    using SafeERC20 for IERC20;
    IFeed public feed; IPool public pool; IRouter public router;
    address public adapter; address public keeper; address public collateral; address public lpToken; address[] public route;
    uint256 internal held; uint256 internal collateralHeld; uint256 internal lpHeld;
    constructor(IERC20 asset_) ERC20("Example", "EX") ERC4626(asset_) {}
    ${offset}
${body}
}`;
const OTHER = (body: string) => `${PLAIN}
contract PriceOracle {
    using SafeERC20 for IERC20;
    IERC4626 public vault; IOracle public oracle; IERC20 public token; address public collateral;
    uint256 public rate; uint256 public updatedAt; mapping(address => uint256) public due;
${body}
}`;
// Vaults that pay Ether, count rewards, or act on what somebody signed.
const HOUSE = (body: string) => `${PLAIN}
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
struct Swap { address token; address router; uint256 amount; bytes data; }
abstract contract House is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;
    address public keeper; uint256 public nonce; uint256 public rate = 1;
    uint256 public totalStaked; uint256 public rewardPerShare; uint256 public updatedAt; uint256 public rewardRate;
    mapping(address => uint256) public staked; mapping(address => uint256) public paid;
    IERC20 internal token;
    function asset() public view returns (address) { return address(token); }
    function totalAssets() public view returns (uint256) { return totalSupply() * rate; }
    function previewWithdraw(uint256 assets) public view returns (uint256) { return assets / rate; }
    function redeem(uint256 shares) external { _burn(msg.sender, shares); token.safeTransfer(msg.sender, shares * rate); }
}
contract Example is House {
    constructor() ERC20("Example", "EX") {}
    using SafeERC20 for IERC20; using Address for address; using Address for address payable; using ECDSA for bytes32;
${body}
}`;
const ASYNC = (body: string) => `${PLAIN}
contract Example is ERC20 {
    mapping(address => mapping(address => bool)) public isOperator; mapping(address => uint256) public pendingRedeem; uint256 public totalManaged;
    constructor() ERC20("Example", "EX") {}
${/function requestRedeem/.test(body) ? '' : 'function requestRedeem(uint256 shares, address controller, address owner) external returns (uint256) { require(owner == msg.sender || isOperator[owner][msg.sender], "not operator"); _transfer(owner, address(this), shares); pendingRedeem[controller] += shares; return 0; }'}
${body}
}`;
const FHE = (body: string) => `
import {FHE, euint64, externalEuint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
interface IConfidentialToken { function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64); }
contract Example is ZamaEthereumConfig {
    IConfidentialToken public token; mapping(address => euint64) private shares; mapping(address => euint64) private requested;
    mapping(address => bool) private waiting; mapping(address => uint64) public due;
    function _credit(address to, euint64 amount) internal {
        euint64 sum = FHE.add(shares[to], amount);
        shares[to] = FHE.select(FHE.ge(sum, shares[to]), sum, shares[to]);
        FHE.allowThis(shares[to]);
    }
    function _move(address from, address to, euint64 amount) internal {
        euint64 moved = FHE.select(FHE.le(amount, shares[from]), amount, FHE.asEuint64(0));
        shares[from] = FHE.sub(shares[from], moved);
        FHE.allowThis(shares[from]);
        _credit(to, moved);
    }
${body}
}`;

const frame = (id: string) => {
  // Virtual shares settle a donation as well, so this one is shown without them.
  if (id === '4626-DONATION') return (body: string) => VAULT(body, '');
  if (id === '4626-OFFSET') return (body: string) => `${PLAIN}\n${body}`;
  if (['4626-ORACLE', '4626-INVERTED', 'ERC20-UNCHECKED', 'REENTRANCY'].includes(id)) return OTHER;
  if (['4626-LATE-BURN', '4626-SIGNED', '4626-LATE-YIELD'].includes(id)) return HOUSE;
  if (id.startsWith('4626')) return VAULT;
  return id.startsWith('7540') ? ASYNC : FHE;
};

const rulesIn = (sources: Record<string, string>) => {
  const result = compileSources(
    bundled,
    Object.fromEntries(Object.entries(sources).map(([f, s]) => [f, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n${s}`])),
    (path) => ({ contents: readFileSync(`node_modules/${path}`, 'utf8') }),
  );
  expect(result.errors).toEqual([]);
  const findings = audit(result, Object.keys(sources));
  return (file: string) => new Set(findings.filter((f) => f.file === file).map((f) => f.rule));
};

describe('explain', () => {
  it('has a page for every rule, and none for rules that do not exist', () => {
    expect(Object.keys(EXPLAIN).sort()).toEqual(RULES.map((r) => r.id).sort());
  });

  // One compile for everything: each snippet is its own file.
  it('shows code that the rule reports, and code that it does not', () => {
    const sources: Record<string, string> = {};
    for (const [id, e] of Object.entries(EXPLAIN)) {
      sources[`${id}.flawed.sol`] = frame(id)(e.flawed);
      sources[`${id}.fixed.sol`] = frame(id)(e.fixed);
    }
    const rules = rulesIn(sources);
    for (const id of Object.keys(EXPLAIN)) {
      expect([id, [...rules(`${id}.flawed.sol`)]]).toEqual([id, expect.arrayContaining([id])]);
      expect([id, [...rules(`${id}.fixed.sol`)]]).toEqual([id, []]);
    }
  });

  it('prints the loss, the link and both versions', () => {
    const text = explainText('4626-auth')!;
    expect(text).toContain('4626-AUTH  critical');
    expect(text).toContain('YieldCore, 28 April 2026, $399K');
    expect(text).toContain('https://www.darknavy.org/');
    expect(text.indexOf('Flawed:')).toBeLessThan(text.indexOf('_burn(owner, shares);'));
    expect(text).toContain('        if (msg.sender != owner) _spendAllowance');
    expect(text).toContain('// vaultlint-ignore 4626-AUTH:');
    for (const line of text.split('\n').filter((l) => !l.startsWith('    ') && !l.startsWith('http'))) expect(line.length).toBeLessThanOrEqual(100);
    expect(explainText('4626-OFFSET')).not.toContain('What it cost');
    expect(explainText('nothing')).toBeUndefined();
    expect(explainMarkdown('4626-AUTH')).toContain('```solidity\nfunction withdraw');
    expect(explainMarkdown('nothing')).toBeUndefined();
  });

  it('knows what a mistyped rule was meant to be', () => {
    expect(closest('4626-ATUH')).toBe('4626-AUTH');
    expect(closest('reentrancy')).toBe('REENTRANCY');
    expect(closest('donation')).toBe('4626-DONATION');
    expect(closest('something-else-entirely')).toBeUndefined();
  });
});
