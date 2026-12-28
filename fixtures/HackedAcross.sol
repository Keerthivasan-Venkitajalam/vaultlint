// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

// Test fixtures: mistakes that sit between two contracts, or between two moments of one call.
// Each comes with the version that does not lose money. Do not deploy.

interface IStrategy {
    function value() external view returns (uint256);
}

interface IConverter {
    function toUnderlying(uint256 amount) external view returns (uint256);
}

interface IPool {
    function calc_withdraw_one_coin(uint256 amount, int128 i) external view returns (uint256);
    function get_virtual_price() external view returns (uint256);
}

/// Two contracts away from the vault: what the pool would pay at this very moment.
contract SpotConverter is IConverter {
    IPool public pool;

    constructor(IPool pool_) {
        pool = pool_;
    }

    function toUnderlying(uint256 amount) external view returns (uint256) {
        return pool.calc_withdraw_one_coin(amount, 0);
    }
}

contract MockConverter is IConverter {
    function toUnderlying(uint256 amount) external pure returns (uint256) {
        return amount;
    }
}

contract CurveStrategy is IStrategy {
    IERC20 public lp;
    address public converter;

    constructor(IERC20 lp_, IPool pool) {
        lp = lp_;
        converter = address(new SpotConverter(pool));
    }

    function value() external view returns (uint256) {
        return IConverter(converter).toUnderlying(lp.balanceOf(address(this)));
    }
}

/// 4626-SPOT: the vault only adds two numbers. One of them can be moved with a large trade.
contract AskingVaultFlawed is ERC20("Asking", "ASK") {
    IERC20 public asset;
    IStrategy public strategy;
    uint256 internal _idle;

    constructor(IERC20 asset_, IERC20 lp, IPool pool) {
        asset = asset_;
        strategy = new CurveStrategy(lp, pool);
    }

    function totalAssets() public view virtual returns (uint256) {
        return _idle + strategy.value();
    }

    function deposit(uint256 assets) external {
        uint256 supply = totalSupply();
        uint256 shares = supply == 0 ? assets : (assets * supply) / totalAssets();
        _idle += assets;
        require(asset.transferFrom(msg.sender, address(this), assets), "transfer");
        _mint(msg.sender, shares);
    }

    function withdraw(uint256 shares) external {
        uint256 assets = (shares * totalAssets()) / totalSupply();
        _burn(msg.sender, shares);
        _idle -= assets;
        require(asset.transfer(msg.sender, assets), "transfer");
    }
}

contract SteadyStrategySafe is IStrategy {
    IERC20 public lp;
    IPool public pool;

    constructor(IERC20 lp_, IPool pool_) {
        lp = lp_;
        pool = pool_;
    }

    /// The virtual price only follows fees, not trades.
    function value() external view returns (uint256) {
        return (lp.balanceOf(address(this)) * pool.get_virtual_price()) / 1e18;
    }
}

contract AskingVaultSafe is AskingVaultFlawed {
    constructor(IERC20 asset_, IERC20 lp, IPool pool) AskingVaultFlawed(asset_, lp, pool) {}

    function totalAssets() public view override returns (uint256) {
        return _idle;
    }
}

interface IController {
    function deposit() external payable;
    function totalAssets() external view returns (uint256);
    function withdraw(uint256 assets, address receiver) external returns (uint256);
}

/// Pays in Ether, and looks at the shares afterwards.
contract EtherVaultFlawed is ERC20("Ether vault", "eVLT"), ReentrancyGuard {
    IController public controller;

    receive() external payable {}

    function deposit(address receiver) external payable nonReentrant {
        uint256 supply = totalSupply();
        _mint(receiver, supply == 0 ? msg.value : (msg.value * supply) / controller.totalAssets());
        controller.deposit{value: msg.value}();
    }

    // 4626-LATE-BURN: the receiver can move the shares before they are counted. The guard does not cover transfer().
    function withdraw(uint256 assets, address receiver) external nonReentrant returns (uint256 shares) {
        shares = (totalSupply() * assets) / controller.totalAssets();
        controller.withdraw(assets, receiver);
        if (balanceOf(msg.sender) < shares) shares = balanceOf(msg.sender);
        _burn(msg.sender, shares);
    }
}

/// Burns what was asked for, before anything leaves.
contract EtherVaultSafe is ERC20("Ether vault", "eVLT"), ReentrancyGuard {
    IController public controller;

    receive() external payable {}

    function deposit(address receiver) external payable nonReentrant {
        uint256 supply = totalSupply();
        _mint(receiver, supply == 0 ? msg.value : (msg.value * supply) / controller.totalAssets());
        controller.deposit{value: msg.value}();
    }

    function withdraw(uint256 assets, address receiver) external nonReentrant returns (uint256 shares) {
        shares = (totalSupply() * assets) / controller.totalAssets();
        if (balanceOf(msg.sender) < shares) shares = balanceOf(msg.sender);
        _burn(msg.sender, shares);
        controller.withdraw(assets, receiver);
    }
}

/// Yield drips in over time and is shared out per share.
abstract contract DripBase {
    IERC20 public token;
    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public debt;
    uint256 public totalStaked;
    uint256 public perShare;
    uint256 public last;
    uint256 public rate;

    function _drip() internal {
        if (totalStaked > 0) perShare += ((block.timestamp - last) * rate * 1e18) / totalStaked;
        last = block.timestamp;
    }

    function _add(uint256 amount) internal {
        totalStaked += amount;
        balanceOf[msg.sender] += amount;
        debt[msg.sender] += (amount * perShare) / 1e18;
        require(token.transferFrom(msg.sender, address(this), amount), "transfer");
    }

    function withdraw() external {
        _drip();
        uint256 amount = balanceOf[msg.sender];
        uint256 pay = amount + (amount * perShare) / 1e18 - debt[msg.sender];
        totalStaked -= amount;
        balanceOf[msg.sender] = 0;
        debt[msg.sender] = 0;
        require(token.transfer(msg.sender, pay), "transfer");
    }
}

contract DripVaultFlawed is DripBase {
    // 4626-LATE-YIELD: a deposit of one transaction shares in all the time since the last drip.
    function deposit(uint256 amount) external {
        _add(amount);
        _drip();
    }
}

contract DripVaultSafe is DripBase {
    function deposit(uint256 amount) external {
        _drip();
        _add(amount);
    }
}

struct Swap {
    address from;
    address to;
    uint256 amount;
    address router;
    bytes data;
}

struct Order {
    bytes signature;
    bytes32 nonce;
    uint256 deadline;
    Swap[] swaps;
}

abstract contract SignedBase is ERC20("Signed", "SGN") {
    using ECDSA for bytes32;

    address public signer;
    mapping(bytes32 => bool) public used;

    function deposit(uint256) external virtual {}

    function withdraw(uint256) external virtual {}

    function _hash(Order calldata order) internal view virtual returns (bytes32);

    function compound(Order calldata order) external {
        require(block.timestamp <= order.deadline && !used[order.nonce], "late");
        require(_hash(order).recover(order.signature) == signer, "signature");
        used[order.nonce] = true;
        for (uint256 i; i < order.swaps.length; ++i) {
            Swap calldata swap = order.swaps[i];
            require(IERC20(swap.from).approve(swap.router, swap.amount), "approve");
            (bool ok, ) = swap.router.call(swap.data);
            require(ok, "swap");
        }
    }
}

contract SignedVaultFlawed is SignedBase {
    // 4626-SIGNED: only the data of each swap is covered. The router and the token are not.
    function _hash(Order calldata order) internal view override returns (bytes32) {
        bytes memory all;
        for (uint256 i; i < order.swaps.length; ++i) all = abi.encodePacked(all, keccak256(order.swaps[i].data));
        return keccak256(abi.encode(address(this), order.nonce, order.deadline, keccak256(all)));
    }
}

contract SignedVaultSafe is SignedBase {
    function _hash(Order calldata order) internal view override returns (bytes32) {
        return keccak256(abi.encode(address(this), order.nonce, order.deadline, order.swaps));
    }
}
