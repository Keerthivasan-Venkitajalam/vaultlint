// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// Test fixture: the same vault with each flaw fixed. vaultlint should report nothing.
contract ConfidentialVaultSafe is ZamaEthereumConfig, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable asset;
    mapping(address => euint64) private _shares;
    euint64 private _totalShares;
    mapping(address => euint64) private _pendingWithdrawal;
    mapping(address => bool) private _withdrawPending;
    mapping(address => uint64) public withdrawable;

    constructor(IERC20 asset_) {
        asset = asset_;
    }

    function deposit(externalEuint64 encAmount, bytes calldata proof, uint64 plainAmount) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        asset.safeTransferFrom(msg.sender, address(this), plainAmount);
        // Overflow guard: keep the old balance if the sum wrapped.
        euint64 sum = FHE.add(_shares[msg.sender], amount);
        _shares[msg.sender] = FHE.select(FHE.ge(sum, _shares[msg.sender]), sum, _shares[msg.sender]);
        FHE.allowThis(_shares[msg.sender]);
        FHE.allow(_shares[msg.sender], msg.sender);
        euint64 total = FHE.add(_totalShares, amount);
        _totalShares = FHE.select(FHE.ge(total, _totalShares), total, _totalShares);
        FHE.allowThis(_totalShares);
    }

    function transferShares(address to, euint64 amount) external {
        require(FHE.isSenderAllowed(amount), "caller may not use this ciphertext");
        ebool enough = FHE.le(amount, _shares[msg.sender]);
        euint64 moved = FHE.select(enough, amount, FHE.asEuint64(0));
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], moved);
        _shares[to] = FHE.add(_shares[to], moved);
        FHE.allowThis(_shares[msg.sender]);
        FHE.allow(_shares[msg.sender], msg.sender);
        FHE.allowThis(_shares[to]);
        FHE.allow(_shares[to], to);
    }

    /// Holders may share their own balance only.
    function grantView(address viewer) external {
        FHE.allow(_shares[msg.sender], viewer);
    }

    function requestWithdraw(uint64 amount) external {
        require(!_withdrawPending[msg.sender], "pending");
        euint64 a = FHE.asEuint64(amount);
        ebool ok = FHE.le(a, _shares[msg.sender]);
        euint64 burn = FHE.select(ok, a, FHE.asEuint64(0));
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], burn);
        FHE.allowThis(_shares[msg.sender]);
        _pendingWithdrawal[msg.sender] = burn;
        FHE.allowThis(burn);
        FHE.makePubliclyDecryptable(burn);
        _withdrawPending[msg.sender] = true;
    }

    /// Verifies the proof for the handle the contract stored, then consumes the request.
    function finalizeWithdraw(bytes calldata cleartexts, bytes calldata proof) external {
        require(_withdrawPending[msg.sender], "nothing pending");
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(_pendingWithdrawal[msg.sender]);
        FHE.checkSignatures(handles, cleartexts, proof);
        _withdrawPending[msg.sender] = false;
        uint64 amount = abi.decode(cleartexts, (uint64));
        withdrawable[msg.sender] += amount;
    }

    function claim() external nonReentrant {
        uint64 amount = withdrawable[msg.sender];
        withdrawable[msg.sender] = 0;
        (bool sent, ) = msg.sender.call{value: amount}("");
        require(sent, "send failed");
    }
}
