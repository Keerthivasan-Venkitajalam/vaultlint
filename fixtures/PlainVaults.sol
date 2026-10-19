// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Test fixture: an ERC-4626 vault exposed to the first-depositor inflation
/// attack and rounding the wrong way. Do not deploy.
contract PlainVaultFlawed is ERC4626 {
    constructor(IERC20 asset_) ERC20("Flawed Vault", "fVLT") ERC4626(asset_) {}

    // 4626-DONATION: share price follows the raw token balance, so a direct
    // transfer ("donation") moves it. No _decimalsOffset override either.
    function totalAssets() public view override returns (uint256) {
        return IERC20(asset()).balanceOf(address(this));
    }

    // 4626-ROUNDING: withdrawing must round shares up, in the vault's favour.
    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return _convertToShares(assets, Math.Rounding.Floor);
    }
}

/// The same vault with the standard mitigations.
contract PlainVaultSafe is ERC4626 {
    uint256 private _managedAssets;

    constructor(IERC20 asset_) ERC20("Safe Vault", "sVLT") ERC4626(asset_) {}

    /// Virtual shares: makes the inflation attack unprofitable and bounds victim loss.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    /// Internal accounting ignores direct transfers.
    function totalAssets() public view override returns (uint256) {
        return _managedAssets;
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        super._deposit(caller, receiver, assets, shares);
        _managedAssets += assets;
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares) internal override {
        _managedAssets -= assets;
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
