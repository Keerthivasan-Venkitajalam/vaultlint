// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// Test fixture: a correct confidential vault whose guards live in modifiers and
/// internal helpers, as real code is usually factored. vaultlint should report
/// nothing (single-function analysis used to flag every one of these).
contract ConfidentialVaultHelpersSafe is ZamaEthereumConfig {
    using SafeERC20 for IERC20;

    IERC20 public immutable asset;
    mapping(address => euint64) private _shares;
    mapping(address => euint64) private _pendingWithdrawal;
    mapping(address => bool) private _withdrawPending;
    mapping(address => uint64) public withdrawable;
    bool private _locked;

    constructor(IERC20 asset_) {
        asset = asset_;
    }

    modifier callerMayUse(euint64 handle) {
        require(FHE.isSenderAllowed(handle), "caller may not use this ciphertext");
        _;
    }

    modifier lock() {
        require(!_locked, "reentrant");
        _locked = true;
        _;
        _locked = false;
    }

    function transferShares(address to, euint64 amount) external callerMayUse(amount) {
        euint64 moved = FHE.select(FHE.le(amount, _shares[msg.sender]), amount, FHE.asEuint64(0));
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], moved);
        _shares[to] = FHE.add(_shares[to], moved);
        _share(msg.sender);
        _share(to);
    }

    /// The ACL grant for a holder's balance, done once for every write.
    function _share(address holder) internal {
        FHE.allowThis(_shares[holder]);
        FHE.allow(_shares[holder], holder);
    }

    function deposit(externalEuint64 encAmount, bytes calldata proof, uint64 plainAmount) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        asset.safeTransferFrom(msg.sender, address(this), plainAmount);
        euint64 sum = FHE.add(_shares[msg.sender], amount);
        _shares[msg.sender] = FHE.select(FHE.ge(sum, _shares[msg.sender]), sum, _shares[msg.sender]);
        _share(msg.sender);
    }

    function requestWithdraw(uint64 amount) external {
        require(!_withdrawPending[msg.sender], "pending");
        euint64 a = FHE.asEuint64(amount);
        euint64 burn = FHE.select(FHE.le(a, _shares[msg.sender]), a, FHE.asEuint64(0));
        _shares[msg.sender] = FHE.sub(_shares[msg.sender], burn);
        _share(msg.sender);
        _pendingWithdrawal[msg.sender] = burn;
        FHE.allowThis(burn);
        FHE.makePubliclyDecryptable(burn);
        _withdrawPending[msg.sender] = true;
    }

    function finalizeWithdraw(bytes calldata cleartexts, bytes calldata proof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(_pendingWithdrawal[msg.sender]);
        FHE.checkSignatures(handles, cleartexts, proof);
        _consume(msg.sender);
        withdrawable[msg.sender] += abi.decode(cleartexts, (uint64));
    }

    /// Replay protection: a request can be finalised once.
    function _consume(address holder) internal {
        require(_withdrawPending[holder], "nothing pending");
        _withdrawPending[holder] = false;
    }

    function claim() external lock {
        uint64 amount = withdrawable[msg.sender];
        (bool sent, ) = msg.sender.call{value: amount}("");
        require(sent, "send failed");
        withdrawable[msg.sender] = 0;
    }
}
