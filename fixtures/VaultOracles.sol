// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Test fixture: values vault shares as collateral at the vault's live
/// exchange rate, which a donation to the vault moves within one transaction.
/// Do not deploy.
contract VaultCollateralOracleFlawed {
    IERC4626 public immutable vault;

    constructor(IERC4626 vault_) {
        vault = vault_;
    }

    function price() external view returns (uint256) {
        return vault.convertToAssets(1e18); // 4626-ORACLE
    }

    function collateralValue(uint256 shares) external view returns (uint256) {
        return vault.previewRedeem(shares); // 4626-ORACLE
    }
}

/// The same oracle, with the rate capped: it may grow by at most 1% per update
/// and is read from storage, so a donation cannot spike it.
contract VaultCollateralOracleSafe {
    IERC4626 public immutable vault;
    uint256 public rate;
    uint256 public updatedAt;

    constructor(IERC4626 vault_) {
        vault = vault_;
        rate = vault_.convertToAssets(1e18);
        updatedAt = block.timestamp;
    }

    function updateRate() external {
        require(block.timestamp >= updatedAt + 1 hours, "too soon");
        uint256 live = vault.convertToAssets(1e18);
        rate = Math.min(live, (rate * 101) / 100);
        updatedAt = block.timestamp;
    }

    function price() external view returns (uint256) {
        return rate;
    }
}

/// A deposit router reads the vault's quotes for slippage protection: not a price oracle.
contract VaultRouter {
    function depositWithMinimum(IERC4626 vault, uint256 assets, uint256 minShares) external returns (uint256 shares) {
        require(vault.previewDeposit(assets) >= minShares, "slippage");
        shares = vault.deposit(assets, msg.sender);
    }
}

/// The same rate without its name: worked out by hand, and asked for with a raw call.
contract HandmadeOracleFlawed {
    IERC4626 public immutable vault;

    constructor(IERC4626 vault_) {
        vault = vault_;
    }

    function exchangeRate() public view returns (uint256) {
        uint256 assets = vault.totalAssets(); // 4626-ORACLE
        uint256 supply = IERC4626(vault).totalSupply();
        return (assets * 1e18) / supply;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        (bool ok, bytes memory data) = address(vault).staticcall(
            abi.encodeWithSignature("convertToAssets(uint256)", 1e18) // 4626-ORACLE
        );
        require(ok, "no rate");
        return (0, int256(abi.decode(data, (uint256))), 0, block.timestamp, 0);
    }
}

/// Worked out by hand, and capped.
contract HandmadeOracleSafe {
    IERC4626 public immutable vault;
    uint256 public immutable ceiling;

    constructor(IERC4626 vault_, uint256 ceiling_) {
        vault = vault_;
        ceiling = ceiling_;
    }

    function exchangeRate() public view returns (uint256) {
        uint256 assets = vault.totalAssets();
        require(assets <= ceiling, "moved too far");
        return (assets * 1e18) / vault.totalSupply();
    }
}
