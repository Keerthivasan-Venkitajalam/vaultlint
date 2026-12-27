// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Test fixture: a confidential share vault with one instance of each flaw
/// vaultlint should report. Do not deploy.
contract ConfidentialVaultFlawed is ZamaEthereumConfig {
    IERC20 public immutable asset;
    mapping(address => euint64) private _shares;
    euint64 private _totalShares;
    mapping(address => euint64) private _pendingWithdrawal;
    mapping(address => uint64) public withdrawable;

    constructor(IERC20 asset_) {
        asset = asset_;
    }

    /// Correct input handling: encrypted input with proof.
    function deposit(externalEuint64 encAmount, bytes calldata proof, uint64 plainAmount) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        asset.transferFrom(msg.sender, address(this), plainAmount); // ERC20-UNCHECKED
        _shares[msg.sender] = FHE.add(_shares[msg.sender], amount); // FHE-OVERFLOW
        FHE.allowThis(_shares[msg.sender]);
        FHE.allow(_shares[msg.sender], msg.sender);
        _totalShares = FHE.add(_totalShares, amount); // FHE-ALLOW-THIS (no allowThis on _totalShares)
    }

    /// Takes a raw handle from the caller: anyone can pass someone else's ciphertext.
    function transferShares(address to, euint64 amount) external { // FHE-HANDLE-AUTH
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], amount); // FHE-UNDERFLOW
        _shares[to] = FHE.add(_shares[to], amount);
        FHE.allowThis(_shares[msg.sender]);
        FHE.allowThis(_shares[to]);
    }

    /// Lets any caller grant any account access to any holder's balance.
    function grantView(address holder, address viewer) external {
        FHE.allow(_shares[holder], viewer); // FHE-ACL-GRANT
    }

    function requestWithdraw(uint64 amount) external {
        euint64 a = FHE.asEuint64(amount);
        ebool ok = FHE.le(a, _shares[msg.sender]);
        euint64 burn = FHE.select(ok, a, FHE.asEuint64(0));
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], burn);
        FHE.allowThis(_shares[msg.sender]);
        _pendingWithdrawal[msg.sender] = burn;
        FHE.allowThis(burn);
        FHE.makePubliclyDecryptable(burn);
    }

    /// Verifies a decryption proof, but for handles the caller chooses, and
    /// never marks the withdrawal as finalised.
    function finalizeWithdraw(bytes32[] calldata handles, bytes calldata cleartexts, bytes calldata proof) external {
        FHE.checkSignatures(handles, cleartexts, proof); // FHE-DECRYPT-HANDLES, FHE-DECRYPT-REPLAY
        uint64 amount = abi.decode(cleartexts, (uint64));
        withdrawable[msg.sender] += amount;
    }

    /// Trusts a cleartext with no proof at all.
    function finalizeUnverified(bytes calldata cleartexts) external {
        uint64 amount = abi.decode(cleartexts, (uint64)); // FHE-DECRYPT-UNVERIFIED
        withdrawable[msg.sender] += amount;
    }

    /// Pays out before updating state, without a reentrancy guard.
    function claim() external {
        uint64 amount = withdrawable[msg.sender];
        (bool sent, ) = msg.sender.call{value: amount}(""); // REENTRANCY
        require(sent, "send failed");
        withdrawable[msg.sender] = 0;
    }

    /// Publishes a chosen holder's confidential balance to the entire network.
    function discloseBalance(address holder) external {
        FHE.makePubliclyDecryptable(_shares[holder]); // FHE-BALANCE-DISCLOSED
    }
}
