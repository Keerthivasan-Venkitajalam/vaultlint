// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// Shared plumbing for the two ERC-7540 (asynchronous) vault fixtures:
/// requests are fulfilled by the vault manager at a fixed price, then claimed.
abstract contract AsyncVaultBase is ERC20 {
    using SafeERC20 for IERC20;

    IERC20 public immutable asset;
    address public immutable manager;
    mapping(address controller => mapping(address operator => bool)) public isOperator;
    mapping(address controller => uint256) public pendingRedeem;
    mapping(address controller => uint256) public claimableAssets;
    mapping(address controller => uint256) public claimableShares;
    mapping(address controller => uint256) public pendingDeposit;

    event OperatorSet(address indexed controller, address indexed operator, bool approved);

    constructor(IERC20 asset_, address manager_) ERC20("Async Vault", "aVLT") {
        asset = asset_;
        manager = manager_;
    }

    function setOperator(address operator, bool approved) external returns (bool) {
        isOperator[msg.sender][operator] = approved;
        emit OperatorSet(msg.sender, operator, approved);
        return true;
    }

    // ERC-7540 views (one request per controller: requestId 0).
    function pendingRedeemRequest(uint256, address controller) external view returns (uint256) {
        return pendingRedeem[controller];
    }

    function claimableRedeemRequest(uint256, address controller) external view returns (uint256) {
        return claimableShares[controller];
    }

    function fulfillRedeem(address controller, uint256 assets) external {
        require(msg.sender == manager, "manager");
        claimableShares[controller] += pendingRedeem[controller];
        pendingRedeem[controller] = 0;
        claimableAssets[controller] += assets;
    }

    function _pay(address receiver, uint256 assets) internal {
        asset.safeTransfer(receiver, assets);
    }
}

/// Test fixture: ERC-7540 flaws. Do not deploy.
contract AsyncVaultFlawed is AsyncVaultBase {
    using SafeERC20 for IERC20;

    constructor(IERC20 asset_, address manager_) AsyncVaultBase(asset_, manager_) {}

    // 7540-AUTH: anyone can queue a redemption of someone else's shares.
    function requestRedeem(uint256 shares, address controller, address owner) external returns (uint256) {
        _transfer(owner, address(this), shares);
        pendingRedeem[controller] += shares;
        return 0;
    }

    // 7540-AUTH: pulls assets from `owner` without checking the caller may act for them.
    function requestDeposit(uint256 assets, address controller, address owner) external returns (uint256) {
        asset.safeTransferFrom(owner, address(this), assets);
        pendingDeposit[controller] += assets;
        return 0;
    }

    // 7540-AUTH: anyone can claim another controller's redemption to any receiver.
    function redeem(uint256 shares, address receiver, address controller) external returns (uint256 assets) {
        assets = claimableAssets[controller] * shares / claimableShares[controller];
        claimableShares[controller] -= shares;
        claimableAssets[controller] -= assets;
        _pay(receiver, assets);
    }

    // 7540-PREVIEW: asynchronous redemptions have no synchronous preview; this must revert.
    function previewRedeem(uint256 shares) external pure returns (uint256) {
        return shares;
    }
}

/// The same vault, following ERC-7540. The ownership checks live in a helper and a modifier.
contract AsyncVaultSafe is AsyncVaultBase {
    using SafeERC20 for IERC20;

    constructor(IERC20 asset_, address manager_) AsyncVaultBase(asset_, manager_) {}

    modifier onlyControllerOrOperator(address controller) {
        require(controller == msg.sender || isOperator[controller][msg.sender], "not operator");
        _;
    }

    function requestRedeem(uint256 shares, address controller, address owner) external returns (uint256) {
        _authorize(owner);
        _transfer(owner, address(this), shares);
        pendingRedeem[controller] += shares;
        return 0;
    }

    function requestDeposit(uint256 assets, address controller, address owner) external returns (uint256) {
        require(owner == msg.sender || isOperator[owner][msg.sender], "not operator");
        asset.safeTransferFrom(owner, address(this), assets);
        pendingDeposit[controller] += assets;
        return 0;
    }

    function redeem(uint256 shares, address receiver, address controller) external onlyControllerOrOperator(controller) returns (uint256 assets) {
        assets = claimableAssets[controller] * shares / claimableShares[controller];
        claimableShares[controller] -= shares;
        claimableAssets[controller] -= assets;
        _pay(receiver, assets);
    }

    function previewRedeem(uint256) external pure returns (uint256) {
        revert("async: no preview");
    }

    function _authorize(address account) internal view {
        if (account != msg.sender && !isOperator[account][msg.sender]) revert("not operator");
    }
}
