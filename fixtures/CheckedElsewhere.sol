// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

// Test fixtures: checks written in ways that real projects write them (Centrifuge's protocol, OpenZeppelin's
// confidential contracts), each next to a contract that looks alike and lacks the check. Do not deploy.

abstract contract Wards {
    mapping(address => uint256) public wards;
    mapping(address => bool) public whitelisted;

    constructor() {
        wards[msg.sender] = 1;
    }

    modifier auth() {
        require(wards[msg.sender] == 1, "not authorized");
        _;
    }

    modifier onlyWhitelisted() {
        require(whitelisted[msg.sender], "not whitelisted");
        _;
    }

    function rely(address user) external auth {
        wards[user] = 1;
    }
}

/// The inner half of an ERC-7540 vault. Only the vault may call it, and the vault asks who acts for whom.
contract RequestManagerSafe is Wards {
    using SafeERC20 for IERC20;

    IERC20 public asset;
    mapping(address => uint256) public pending;
    mapping(address => uint256) public claimable;

    function requestRedeem(uint256 shares, address controller, address owner) external auth returns (bool) {
        pending[controller] += shares;
        asset.safeTransferFrom(owner, address(this), shares);
        return true;
    }

    function redeem(uint256 shares, address receiver, address controller) external auth returns (uint256) {
        claimable[controller] -= shares;
        asset.safeTransfer(receiver, shares);
        return shares;
    }

    function withdraw(uint256 assets, address receiver, address controller) external returns (uint256) {
        if (wards[msg.sender] != 1) revert("not authorized");
        claimable[controller] -= assets;
        asset.safeTransfer(receiver, assets);
        return assets;
    }
}

/// Each function asks something about the caller or the owner, and none asks whether one may act for the other.
contract RequestManagerFlawed is Wards {
    using SafeERC20 for IERC20;

    IERC20 public asset;
    mapping(address => uint256) public pending;
    mapping(address => uint256) public claimable;

    // 7540-AUTH: looks at the owner's place on the list, not at the caller's.
    function requestRedeem(uint256 shares, address controller, address owner) external returns (bool) {
        require(wards[owner] == 1, "not authorized");
        pending[controller] += shares;
        asset.safeTransferFrom(owner, address(this), shares);
        return true;
    }

    // 7540-AUTH: every customer is on the whitelist.
    function redeem(uint256 shares, address receiver, address controller) external onlyWhitelisted returns (uint256) {
        claimable[controller] -= shares;
        asset.safeTransfer(receiver, shares);
        return shares;
    }

    // 7540-AUTH: a number in a mapping can also be a balance, and anyone can have one.
    function deposit(uint256 assets, address receiver, address controller) external returns (uint256) {
        require(claimable[msg.sender] != 0, "nothing to claim");
        claimable[controller] -= assets;
        asset.safeTransfer(receiver, assets);
        return assets;
    }

    // 7540-AUTH: the caller writes the receiver, so this holds for everyone.
    function withdraw(uint256 assets, address receiver, address controller) external returns (uint256) {
        require(msg.sender == receiver, "not the receiver");
        claimable[controller] -= assets;
        asset.safeTransfer(receiver, assets);
        return assets;
    }

    // 7540-AUTH: keeps one account out and lets all others in.
    function mint(uint256 shares, address receiver, address controller) external returns (uint256) {
        require(msg.sender != address(asset), "not the asset");
        claimable[controller] -= shares;
        asset.safeTransfer(receiver, shares);
        return shares;
    }
}

abstract contract Batches is ZamaEthereumConfig {
    using FHE for *;

    address internal _token;
    mapping(address => euint64) internal _refunds;
    mapping(address => euint64) internal _deposits;
    euint64 internal _total;
    uint64 public cap;
    bytes32 internal _request;
    uint64 public settled;

    event Disclosed(euint64 indexed amount, uint64 cleartext);

    function token() public view returns (address) {
        return _token;
    }
}

/// Grants in a chain, a callback from one known token, settings and encrypted inputs in the same bytes.
contract BatcherSafe is Batches {
    using FHE for *;

    function onConfidentialTransferReceived(address, address from, euint64 amount, bytes calldata) external returns (bytes4) {
        require(msg.sender == address(token()), "not the token");
        euint64 total = _total.add(amount).allowThis();
        ebool fits = total.ge(amount);
        euint64 joined = fits.select(amount, FHE.asEuint64(0)).allowThis().allow(from);
        _total = total;
        _deposits[from] = joined;
        _refunds[from] = (_refunds[from].isInitialized() ? _refunds[from].add(amount.sub(joined)) : amount.sub(joined)).allowThis().allow(from);
        return this.onConfidentialTransferReceived.selector;
    }

    function claimRefund() external {
        _refunds[msg.sender] = euint64.wrap(0);
    }

    function install(bytes calldata initData) external {
        require(msg.sender == _token, "not the token");
        cap = abi.decode(initData, (uint64));
    }

    function installEncrypted(bytes calldata initData) external {
        require(msg.sender == _token, "not the token");
        (externalEuint64 first, bytes memory inputProof) = abi.decode(initData, (externalEuint64, bytes));
        _total = FHE.fromExternal(first, inputProof).allowThis();
    }

    /// Says what is in a ciphertext to whoever listens. The proof exists only when it may be known.
    function disclose(euint64 amount, uint64 cleartext, bytes calldata decryptionProof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(amount);
        handles.checkSignatures(abi.encode(cleartext), decryptionProof);
        emit Disclosed(amount, cleartext);
    }

    function settle(uint64 cleartext, bytes calldata decryptionProof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = _request;
        handles.checkSignatures(abi.encode(cleartext), decryptionProof);
        delete _request;
        settled = cleartext;
    }
}

contract BatcherFlawed is Batches {
    using FHE for *;

    // FHE-HANDLE-AUTH: the caller also says which token it is.
    function onConfidentialTransferReceived(address token_, address from, euint64 amount, bytes calldata) external returns (bytes4) {
        require(msg.sender == token_, "not the token");
        _deposits[from] = amount.allow(from); // FHE-ALLOW-THIS: only the holder gets a grant
        _total = _total.add(amount).allowTransient(address(this)); // FHE-ALLOW-THIS: gone after this transaction
        return this.onConfidentialTransferReceived.selector;
    }

    // FHE-DECRYPT-UNVERIFIED: whoever calls decides what the decryption said.
    function settleData(uint256 requestId, bytes calldata data) external {
        require(bytes32(requestId) == _request, "unknown");
        delete _request;
        settled = abi.decode(data, (uint64));
    }

    // FHE-DECRYPT-HANDLES: a true proof, about a ciphertext the caller chose.
    function settle(bytes32[] memory handles, uint64 cleartext, bytes calldata decryptionProof) external {
        handles.checkSignatures(abi.encode(cleartext), decryptionProof);
        delete _request;
        settled = cleartext;
    }

    // FHE-HANDLE-AUTH: proves the amount like disclose() does, and then also counts with it.
    // FHE-DECRYPT-REPLAY: the same proof works again and again.
    function discloseAndTake(euint64 amount, uint64 cleartext, bytes calldata decryptionProof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(amount);
        handles.checkSignatures(abi.encode(cleartext), decryptionProof);
        _deposits[msg.sender] = _deposits[msg.sender].add(amount).allowThis();
    }
}
