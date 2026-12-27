// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

// Test fixtures: the mistakes behind real vault losses, cut down to their shape,
// each with the version that does not lose money. Do not deploy.

/// The owner check went missing in a rewrite of withdraw and redeem.
contract RwaVaultFlawed is ERC4626 {
    using SafeERC20 for IERC20;

    mapping(address => uint256) internal _principal;

    constructor(IERC20 asset_) ERC20("RWA Vault", "rVLT") ERC4626(asset_) {}

    // 4626-AUTH: nobody asks who is calling.
    function withdraw(uint256 assets, address receiver, address owner) public override returns (uint256 shares) {
        shares = previewWithdraw(assets);
        _pay(owner, receiver, assets, shares);
    }

    // 4626-AUTH: the same mistake; checking tx.origin or the receiver would not help either.
    function redeem(uint256 shares, address receiver, address owner) public override returns (uint256 assets) {
        require(receiver != address(0), "receiver");
        assets = previewRedeem(shares);
        _burn(owner, shares);
        IERC20(asset()).safeTransfer(receiver, assets);
    }

    function _pay(address owner, address receiver, uint256 assets, uint256 shares) internal {
        _principal[owner] -= assets;
        _burn(owner, shares);
        IERC20(asset()).safeTransfer(receiver, assets);
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}

/// Three ways to ask, all fine: an allowance, an operator list, a restricted caller.
contract RwaVaultSafe is ERC4626 {
    using SafeERC20 for IERC20;

    address public immutable router;

    constructor(IERC20 asset_, address router_) ERC20("RWA Vault", "rVLT") ERC4626(asset_) {
        router = router_;
    }

    modifier onlyRouter() {
        require(_msgSender() == router, "router only");
        _;
    }

    function withdraw(uint256 assets, address receiver, address owner) public override returns (uint256 shares) {
        shares = previewWithdraw(assets);
        address caller = _msgSender();
        if (caller != owner) _spendAllowance(owner, caller, shares);
        _burn(owner, shares);
        IERC20(asset()).safeTransfer(receiver, assets);
    }

    function redeem(uint256 shares, address receiver, address owner) public override onlyRouter returns (uint256 assets) {
        assets = previewRedeem(shares);
        _burn(owner, shares);
        IERC20(asset()).safeTransfer(receiver, assets);
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}

interface IWETH is IERC20 {
    function withdraw(uint256) external;
}

/// _deposit was rewritten for Ether, and the inherited mint() still leads to it.
contract StakingFlawed is ERC4626 {
    using SafeERC20 for IERC20;

    uint256 internal _staked;

    constructor(IERC20 weth) ERC20("Staked Ether", "stETH2") ERC4626(weth) {}

    function totalAssets() public view override returns (uint256) {
        return _staked;
    }

    function deposit(uint256 assets, address receiver) public override returns (uint256 shares) {
        shares = previewDeposit(assets);
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), assets);
        IWETH(asset()).withdraw(assets);
        _deposit(msg.sender, receiver, assets, shares);
    }

    function depositETH(address receiver) external payable returns (uint256 shares) {
        shares = previewDeposit(msg.value);
        _deposit(msg.sender, receiver, msg.value, shares);
    }

    // 4626-UNPAID: deposit() and depositETH() collect first. mint() does not.
    function _deposit(address, address receiver, uint256 assets, uint256 shares) internal virtual override {
        _staked += assets;
        _mint(receiver, shares);
    }

    receive() external payable {}
}

/// The same vault with the second way in closed.
contract StakingSafe is StakingFlawed {
    constructor(IERC20 weth) StakingFlawed(weth) {}

    function mint(uint256, address) public pure override returns (uint256) {
        revert("use deposit");
    }
}

interface IPriceFeed {
    function getQuote(uint256 amount, address token) external view returns (uint256);
}

library Holdings {
    function valueOf(IPriceFeed feed, address token) internal view returns (uint256) {
        return feed.getQuote(IERC20(token).balanceOf(address(this)), token);
    }
}

/// Counts whatever collateral happens to be in the contract, at an oracle's price.
contract BasketVaultFlawed is ERC4626 {
    IPriceFeed public immutable feed;
    address public immutable collateral;
    uint256 internal _idle;

    constructor(IERC20 asset_, IPriceFeed feed_, address collateral_) ERC20("Basket", "bVLT") ERC4626(asset_) {
        feed = feed_;
        collateral = collateral_;
    }

    // 4626-NAV: collateral sent in by a stranger lifts the share price at once.
    function totalAssets() public view override returns (uint256) {
        return _idle + Holdings.valueOf(feed, collateral);
    }
}

/// Counts only what the vault itself put there.
contract BasketVaultSafe is ERC4626 {
    IPriceFeed public immutable feed;
    address public immutable collateral;
    uint256 internal _idle;
    uint256 internal _collateralHeld;

    constructor(IERC20 asset_, IPriceFeed feed_, address collateral_) ERC20("Basket", "bVLT") ERC4626(asset_) {
        feed = feed_;
        collateral = collateral_;
    }

    function totalAssets() public view override returns (uint256) {
        return _idle + feed.getQuote(_collateralHeld, collateral);
    }
}

interface IOracle {
    function getPrices(address collateral) external view returns (uint256);
}

/// A lending pair that keeps its exchange rate upside down.
contract PairFlawed {
    uint256 internal constant PRECISION = 1e36;

    IOracle public immutable oracle;
    address public immutable collateral;
    uint256 public exchangeRate;

    constructor(IOracle oracle_, address collateral_) {
        oracle = oracle_;
        collateral = collateral_;
    }

    // 4626-INVERTED: zero once the price passes 1e36, and then every loan is covered.
    function updateExchangeRate() external {
        exchangeRate = PRECISION / oracle.getPrices(collateral);
    }
}

contract PairSafe {
    IOracle public immutable oracle;
    address public immutable collateral;
    uint256 public exchangeRate;

    constructor(IOracle oracle_, address collateral_) {
        oracle = oracle_;
        collateral = collateral_;
    }

    function updateExchangeRate() external {
        uint256 price = oracle.getPrices(collateral);
        uint256 rate = 1e36 / price;
        require(rate > 0, "price too high");
        exchangeRate = rate;
    }
}

interface IRouter {
    function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external;
}

interface ICurvePool {
    function calc_withdraw_one_coin(uint256 amount, int128 i) external view returns (uint256);
}

/// Four doors left open: an exit that forgets the shares, a call the caller writes,
/// a harvest that takes any price, and a value read from a pool.
contract OpenDoorsFlawed is ERC4626 {
    using SafeERC20 for IERC20;

    ICurvePool public immutable pool;
    IRouter public immutable router;
    address public immutable adapter;
    address public keeper;
    address[] public route;
    uint256 internal _lp;

    constructor(IERC20 usd, ICurvePool p, IRouter r, address a) ERC20("Open Doors", "OPEN") ERC4626(usd) {
        pool = p;
        router = r;
        adapter = a;
        keeper = msg.sender;
    }

    // 4626-SPOT: the pool's answer for this very moment.
    function totalAssets() public view override returns (uint256) {
        return pool.calc_withdraw_one_coin(_lp, 0);
    }

    // 4626-UNBURNED: the shares stay where they are.
    function emergencyExit() external {
        uint256 mine = balanceOf(msg.sender);
        IERC20(asset()).safeTransfer(msg.sender, mine);
    }

    // 4626-CALLDATA: whoever calls writes the order.
    function rebalance(bytes calldata order) external {
        _trade(order);
    }

    function _trade(bytes memory order) internal {
        (bool ok,) = adapter.call(order);
        require(ok, "trade failed");
    }

    // 4626-SLIPPAGE: zero is an acceptable price.
    function harvest(uint256 amount) external {
        router.swapExactTokensForTokens(amount, 0, route, address(this), block.timestamp);
    }
}

/// The same vault with the doors closed.
contract OpenDoorsSafe is ERC4626 {
    using SafeERC20 for IERC20;

    IPriceFeed public immutable feed;
    IRouter public immutable router;
    address public immutable adapter;
    address public immutable lpToken;
    address public keeper;
    address[] public route;
    uint256 internal _lp;

    modifier onlyKeeper() {
        require(msg.sender == keeper, "not the keeper");
        _;
    }

    constructor(IERC20 usd, IPriceFeed f, IRouter r, address a, address lp) ERC20("Closed Doors", "SHUT") ERC4626(usd) {
        feed = f;
        router = r;
        adapter = a;
        lpToken = lp;
        keeper = msg.sender;
    }

    function totalAssets() public view override returns (uint256) {
        return feed.getQuote(_lp, lpToken);
    }

    function emergencyExit() external {
        uint256 mine = balanceOf(msg.sender);
        _burn(msg.sender, mine);
        IERC20(asset()).safeTransfer(msg.sender, mine);
    }

    function rebalance(bytes calldata order) external onlyKeeper {
        (bool ok,) = adapter.call(order);
        require(ok, "trade failed");
    }

    function harvest(uint256 amount) external {
        uint256 least = feed.getQuote(amount, route[0]) * 99 / 100;
        router.swapExactTokensForTokens(amount, least, route, address(this), block.timestamp);
    }
}

/// A sender that only takes a different branch is not an access check, and a whitelist that is off is none either.
contract BranchFlawed is StakingFlawed {
    address public partner;
    bool public listed;
    mapping(address => bool) public list;

    constructor(IERC20 weth) StakingFlawed(weth) {}

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (listed && !list[msg.sender]) revert("not on the list");
        if (msg.sender != partner) shares -= shares / 1000;
        caller;
        _staked += assets;
        _mint(receiver, shares);
    }
}

interface IV3Router {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function exactInput(ExactInputParams calldata params) external payable returns (uint256);
}

interface IStableSwap {
    function get_dy(int128 i, int128 j, uint256 dx) external view returns (uint256);
    function exchange(int128, int128, uint256, uint256) external returns (uint256);
}

/// A strategy whose harvest is open to everyone except contracts, which keeps nobody out.
contract HarvestFlawed {
    IV3Router public immutable router;
    IStableSwap public immutable pool;
    bytes public path;

    constructor(IV3Router r, IStableSwap p) {
        router = r;
        pool = p;
    }

    function harvest() external {
        require(msg.sender == tx.origin, "no contracts");
        IV3Router.ExactInputParams memory order = IV3Router.ExactInputParams(path, address(this), block.timestamp, 1e18, 0);
        router.exactInput(order); // 4626-SLIPPAGE
    }

    function compound() external {
        pool.exchange(0, 1, 1e18, 0); // 4626-SLIPPAGE: the interface does not name its arguments
    }
}

/// The same, asked for a quote first, checked afterwards, or left to the keepers.
contract HarvestSafe {
    IV3Router public immutable router;
    IStableSwap public immutable pool;
    bytes public path;
    mapping(address => bool) public keepers;

    constructor(IV3Router r, IStableSwap p) {
        router = r;
        pool = p;
        keepers[msg.sender] = true;
    }

    function harvest() external {
        if (!keepers[msg.sender]) revert("keepers only");
        router.exactInput(IV3Router.ExactInputParams({path: path, recipient: address(this), deadline: block.timestamp, amountIn: 1e18, amountOutMinimum: 0}));
    }

    function compound() external {
        uint256 got;
        got = pool.exchange(0, 1, 1e18, 0);
        require(got >= 0.99e18, "bad price");
    }

    function tend() external {
        uint256 quote = pool.get_dy(0, 1, 1e18);
        if (quote > 1e18) pool.exchange(0, 1, 1e18, 0);
    }
}
