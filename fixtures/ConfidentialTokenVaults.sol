// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// The ERC-7984 confidential token functions these vaults use. A transfer that
/// exceeds the sender's balance does not revert: it moves zero and returns the
/// encrypted amount actually transferred.
interface IConfidentialToken {
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64 transferred);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);
}

/// Test fixture: credits depositors with the amount they asked to send, not the
/// amount the token moved. Do not deploy.
contract ConfidentialTokenVaultFlawed is ZamaEthereumConfig {
    IConfidentialToken public immutable token;
    mapping(address => euint64) private _balances;

    constructor(IConfidentialToken token_) {
        token = token_;
    }

    /// Return value discarded: a depositor with no tokens is credited anyway.
    function deposit(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransferFrom(msg.sender, address(this), amount); // 7984-SILENT
        euint64 sum = FHE.add(_balances[msg.sender], amount);
        _balances[msg.sender] = FHE.select(FHE.ge(sum, _balances[msg.sender]), sum, _balances[msg.sender]);
        FHE.allowThis(_balances[msg.sender]);
        FHE.allow(_balances[msg.sender], msg.sender);
    }

    /// Return value kept but not used: the credit is still the requested amount.
    function depositFor(address account, externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        FHE.allowTransient(amount, address(token));
        euint64 sent = token.confidentialTransferFrom(msg.sender, address(this), amount);
        FHE.allowThis(sent);
        _balances[account] = FHE.add(_balances[account], amount); // 7984-SILENT, FHE-OVERFLOW
        FHE.allowThis(_balances[account]);
    }
}

/// The same vault, crediting what the token reports as transferred.
contract ConfidentialTokenVaultSafe is ZamaEthereumConfig {
    IConfidentialToken public immutable token;
    mapping(address => euint64) private _balances;

    constructor(IConfidentialToken token_) {
        token = token_;
    }

    function deposit(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        FHE.allowTransient(amount, address(token));
        euint64 sent = token.confidentialTransferFrom(msg.sender, address(this), amount);
        _credit(msg.sender, sent);
    }

    function withdraw(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        euint64 safe = FHE.select(FHE.le(amount, _balances[msg.sender]), amount, FHE.asEuint64(0));
        _balances[msg.sender] = FHE.sub(_balances[msg.sender], safe);
        FHE.allowThis(_balances[msg.sender]);
        FHE.allow(_balances[msg.sender], msg.sender);
        FHE.allowTransient(safe, address(token));
        token.confidentialTransfer(msg.sender, safe);
    }

    function _credit(address account, euint64 sent) internal {
        euint64 sum = FHE.add(_balances[account], sent);
        _balances[account] = FHE.select(FHE.ge(sum, _balances[account]), sum, _balances[account]);
        FHE.allowThis(_balances[account]);
        FHE.allow(_balances[account], account);
    }
}
