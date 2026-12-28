// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

// Test fixtures: what the reports of public audit contests taught (see docs/BACKTEST.md): alerts that were
// wrong, and mistakes that were missed. Each comes with a contract that looks alike. Do not deploy.

// ---------- answers that need no check ----------

interface IPositions {
    function transferFrom(address from, address to, uint256 id) external;
}

/// An ERC-20 written down without its answers. A token that returns false goes unnoticed.
interface IForgetful {
    function allowance(address owner, address spender) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external;
}

interface IWrappedCoin {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
    function transfer(address to, uint256 amount) external returns (bool);
}

IERC20 constant USDE = IERC20(0x4c9EDD5852cd905f086C759E8383e09bff1E68B3);

abstract contract Desk {
    address public immutable TOKEN;

    constructor(address token) {
        TOKEN = token;
    }
}

contract NamedTokensSafe is Desk {
    IERC20 constant WETH = IERC20(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    IPositions public positions;
    IWrappedCoin public coin;

    constructor(IPositions positions_, IWrappedCoin coin_) Desk(address(USDE)) {
        positions = positions_;
        coin = coin_;
    }

    function take(address to, uint256 id, uint256 amount) external {
        positions.transferFrom(msg.sender, to, id);
        coin.transfer(to, amount);
        WETH.approve(to, amount);
        IERC20(TOKEN).transfer(to, amount);
    }
}

contract NamedTokensFlawed is Desk {
    /// Answers false when it cannot pay.
    IERC20 constant LDO = IERC20(0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32);
    IForgetful public forgetful;

    constructor(address token, IForgetful forgetful_) Desk(token) {
        forgetful = forgetful_;
    }

    function take(address to, uint256 amount) external {
        forgetful.transferFrom(msg.sender, to, amount);
        LDO.transfer(to, amount);
        IERC20(TOKEN).transfer(to, amount);
    }
}

// ---------- code that runs in the caller's own proxy ----------

/// Keeps nothing, and refuses to run as itself: whoever chooses the bytes chooses them for their own proxy.
contract ProxyActionSafe {
    address public immutable self;

    constructor() {
        self = address(this);
    }

    modifier onlyDelegatecall() {
        if (address(this) == self) revert();
        _;
    }

    function deposit(IERC20 token, uint256 amount) external onlyDelegatecall {
        SafeERC20.safeTransferFrom(token, msg.sender, address(this), amount);
    }

    function withdraw(IERC20 token, uint256 amount) external onlyDelegatecall {
        SafeERC20.safeTransfer(token, msg.sender, amount);
    }

    function send(address target, bytes calldata data) external onlyDelegatecall {
        (bool ok, ) = target.call(data);
        require(ok);
    }
}

/// The same check, the other way around: this one runs as itself.
contract DirectActionFlawed {
    address public immutable self = address(this);

    modifier onlyDirect() {
        require(address(this) == self);
        _;
    }

    function deposit(IERC20 token, uint256 amount) external onlyDirect {
        SafeERC20.safeTransferFrom(token, msg.sender, address(this), amount);
    }

    function withdraw(IERC20 token, uint256 amount) external onlyDirect {
        SafeERC20.safeTransfer(token, msg.sender, amount);
    }

    function send(address target, bytes calldata data) external onlyDirect {
        (bool ok, ) = target.call(data);
        require(ok);
    }
}

/// A vault behind a proxy checks the same thing, and there the proxy is the vault.
contract ProxiedVaultFlawed {
    address private immutable self = address(this);
    mapping(address => uint256) public points;

    modifier onlyProxy() {
        require(address(this) != self);
        _;
    }

    function deposit(uint256 amount) external onlyProxy {
        points[msg.sender] += amount;
    }

    function withdraw(uint256 amount) external onlyProxy {
        points[msg.sender] -= amount;
    }

    function send(address target, bytes calldata data) external onlyProxy {
        (bool ok, ) = target.call(data);
        require(ok);
    }
}

// ---------- rates that a donation does not move ----------

interface IPod {
    function convertToAssets(uint256 shares) external view returns (uint256);
}

interface ILoosePod {
    function convertToAssets(uint256 shares) external view returns (uint256);
}

interface ISyncedPod {
    function convertToAssets(uint256 shares) external view returns (uint256);
}

/// Counts what it was given in a variable.
contract BookedPodSafe is IPod, ERC20("Pod", "POD") {
    using SafeERC20 for IERC20;
    IERC20 public immutable asset;
    uint256 internal booked;

    constructor(IERC20 asset_) {
        asset = asset_;
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return Math.mulDiv(shares, booked + 1, totalSupply() + 1e6);
    }

    function bond(uint256 assets) external {
        _mint(msg.sender, Math.mulDiv(assets, totalSupply() + 1e6, booked + 1));
        booked += assets;
        asset.safeTransferFrom(msg.sender, address(this), assets);
    }
}

contract LoosePod is ILoosePod, ERC20("Pod", "POD") {
    IERC20 public asset;

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return Math.mulDiv(shares, asset.balanceOf(address(this)) + 1, totalSupply() + 1e6);
    }
}

/// Counts in a variable too, and lets anyone set the variable to the balance.
contract SyncedPod is ISyncedPod, ERC20("Pod", "POD") {
    IERC20 public asset;
    uint256 internal booked;

    function sync() external {
        booked = asset.balanceOf(address(this));
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return Math.mulDiv(shares, booked + 1, totalSupply() + 1e6);
    }
}

contract PodPriceSafe {
    IPod public pod;

    function price() external view returns (uint256) {
        return pod.convertToAssets(1e18);
    }
}

contract PodPriceFlawed {
    ILoosePod public loose;
    ISyncedPod public synced;

    function price() external view returns (uint256) {
        return loose.convertToAssets(1e18);
    }

    function syncedPrice() external view returns (uint256) {
        return synced.convertToAssets(1e18);
    }
}

// ---------- virtual shares kept in the share token ----------

contract PaddedShare is ERC20("Share", "SHR") {
    uint256 private constant VIRTUAL = 1e6;

    function sharesFor(uint256 assets, uint256 held) external view returns (uint256) {
        uint256 supply = totalSupply();
        supply += VIRTUAL;
        held += VIRTUAL;
        return Math.mulDiv(assets, supply, held);
    }
}

contract BareShare is ERC20("Share", "SHR") {
    function sharesFor(uint256 assets, uint256 held) external view returns (uint256) {
        uint256 supply = totalSupply();
        supply += held;
        return Math.mulDiv(assets, supply, held);
    }
}

abstract contract SplitVault {
    using SafeERC20 for IERC20;
    IERC20 internal _asset;
    mapping(address => uint256) public shares;

    function totalAssets() public view returns (uint256) {
        return _asset.balanceOf(address(this));
    }

    function convertToShares(uint256 assets) public view virtual returns (uint256);

    function deposit(uint256 assets) external {
        uint256 made = convertToShares(assets);
        _asset.safeTransferFrom(msg.sender, address(this), assets);
        shares[msg.sender] += made;
    }
}

contract SplitVaultSafe is SplitVault {
    PaddedShare public share;

    function convertToShares(uint256 assets) public view override returns (uint256) {
        return share.sharesFor(assets, totalAssets());
    }
}

contract SplitVaultFlawed is SplitVault {
    BareShare public share;

    function convertToShares(uint256 assets) public view override returns (uint256) {
        return share.sharesFor(assets, totalAssets());
    }
}

// ---------- money first, books later ----------

abstract contract Till is ERC20("Till", "TILL") {
    using SafeERC20 for IERC20;
    IERC20 public asset;
    uint256 internal booked;
    mapping(address => uint256) internal credit;

    function totalAssets() public view returns (uint256) {
        return booked;
    }

    function deposit(uint256 assets) external payable {
        asset.safeTransferFrom(msg.sender, address(this), assets);
        booked += assets;
        credit[msg.sender] += msg.value;
        _mint(msg.sender, assets);
    }

    function _send(address to, uint256 amount) internal {
        (bool ok, ) = to.call{value: amount}("");
        require(ok);
    }
}

contract PaysFirstFlawed is Till {
    using SafeERC20 for IERC20;

    /// The shares are still there while a token that calls its receiver is on its way.
    function withdraw(uint256 assets, address receiver) external {
        asset.safeTransfer(receiver, assets);
        booked -= assets;
        _burn(msg.sender, assets);
    }

    /// The payment sits in a helper, the entry in the books after it.
    function claim() external {
        uint256 due = credit[msg.sender];
        _send(msg.sender, due);
        credit[msg.sender] = 0;
    }
}

contract PaysFirstSafe is Till {
    using SafeERC20 for IERC20;
    IERC20 constant WETH = IERC20(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    bool private busy;
    uint256 public lastPaid;

    modifier alone() {
        require(!busy);
        busy = true;
        _;
        busy = false;
    }

    function withdraw(uint256 assets, address receiver) external {
        booked -= assets;
        _burn(msg.sender, assets);
        asset.safeTransfer(receiver, assets);
        lastPaid = block.timestamp;
    }

    /// Late, and locked.
    function redeem(uint256 assets, address receiver) external alone {
        asset.safeTransfer(receiver, assets);
        _burn(msg.sender, assets);
    }

    /// Late, and locked by hand.
    function exit(uint256 assets) external {
        require(!busy);
        busy = true;
        asset.safeTransfer(msg.sender, assets);
        _burn(msg.sender, assets);
        busy = false;
    }

    /// WETH does not call its receiver.
    function redeemWrapped(uint256 assets) external {
        WETH.transfer(msg.sender, assets);
        _burn(msg.sender, assets);
    }

    /// Pays on one branch and keeps books on the other.
    function claim(bool now_) external {
        uint256 due = credit[msg.sender];
        if (now_) {
            credit[msg.sender] = 0;
            _send(msg.sender, due);
            return;
        }
        credit[msg.sender] = due + 1;
    }
}

// ---------- the least that may come back ----------

struct Exit {
    address token;
    uint256 minOut;
    address receiver;
}

interface IWrapper {
    function redeem(address receiver, uint256 shares, address tokenOut, uint256 minTokenOut) external returns (uint256);
    function exit(Exit memory order) external returns (uint256);
    function mint(uint256 mintAmount) external;
}

abstract contract Wrapping {
    using SafeERC20 for IERC20;
    IWrapper public wrapper;
    address public out;
    mapping(address => uint256) public shares;

    function totalAssets() external view returns (uint256) {
        return shares[address(this)];
    }

    function deposit(uint256 amount) external {
        shares[msg.sender] += amount;
        wrapper.mint(0);
    }

    function _leave(uint256 amount) internal returns (uint256 got) {
        shares[msg.sender] -= amount;
        got = wrapper.redeem(address(this), amount, out, 0);
    }
}

contract ZeroMinimumFlawed is Wrapping {
    function redeem(uint256 amount) external returns (uint256 got) {
        got = _leave(amount);
    }

    function withdraw(uint256 amount) external {
        shares[msg.sender] -= amount;
        wrapper.exit(Exit({token: out, minOut: 0, receiver: msg.sender}));
    }
}

contract ZeroMinimumSafe is Wrapping {
    /// Zero on the way, and measured by the function that called.
    function redeem(uint256 amount, uint256 wanted) external returns (uint256 got) {
        got = _leave(amount);
        uint256 net = got - 1;
        require(net >= wanted);
    }

    function withdraw(uint256 amount, uint256 atLeast) external {
        shares[msg.sender] -= amount;
        wrapper.exit(Exit({token: out, minOut: atLeast, receiver: msg.sender}));
    }
}
