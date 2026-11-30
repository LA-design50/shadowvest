// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {VestingWalletCliffConfidential} from "@openzeppelin/confidential-contracts/finance/VestingWalletCliffConfidential.sol";

/// @title ShadowVestingWallet —— 保密线性解锁钱包（克隆实现，带 cliff、快照、可撤销、审计员只读视图）
/// @dev 基于 OZ v0.5.3 VestingWalletCliffConfidential，由 ShadowVestingFactory 以 EIP-1167 克隆部署。
///
/// 角色：
///   - beneficiary（owner）：领取、生成快照、解密自己的额度
///   - revoker（可为 0）：撤销未解锁部分，可解密回收额；看不到钱包余额
///   - auditor（可为 0）：只读。可生成快照并解密总额 / 已解锁 / 可领取 / 已领取 / 回收额；不能动任何资金
///   - factory：创建本钱包的工厂，仅用于代审计员批量生成快照（工厂侧校验调用者是审计员）
///
/// 克隆注意：克隆不执行构造函数，initialize() 里必须再调一次 FHE.setCoprocessor。
/// 密文条件一律用 FHE.select；`if` 只用于明文（时间戳、_revokedAt、地址）。
contract ShadowVestingWallet is VestingWalletCliffConfidential, ZamaEthereumConfig {
    struct Snapshot {
        euint128 totalAllocation; // 历史总分配额 = 已释放 + 当前余额
        euint128 vested; // 截至 timestamp 已解锁（含已领取）
        euint128 releasable; // 截至 timestamp 可领取
        euint128 released; // 截至 timestamp 已领取
        uint64 timestamp;
    }

    mapping(address token => Snapshot) private _snapshots;
    address private _revoker;
    address private _auditor;
    address private _factory;
    uint64 private _revokedAt;

    event SnapshotUpdated(address indexed token, address indexed by, uint64 timestamp);
    event VestingRevoked(address indexed token, euint64 returnedAmount, uint64 revokedAt);

    error ShadowVestingNotRevocable();
    error ShadowVestingUnauthorizedRevoker(address caller);
    error ShadowVestingAlreadyRevoked();
    error ShadowVestingUnauthorizedViewer(address caller);

    constructor() {
        _disableInitializers();
    }

    function initialize(
        address beneficiary,
        uint48 startTimestamp,
        uint48 durationSeconds,
        uint48 cliffSeconds,
        address revoker_,
        address auditor_
    ) external initializer {
        __VestingWalletCliffConfidential_init(beneficiary, startTimestamp, durationSeconds, cliffSeconds);
        _revoker = revoker_;
        _auditor = auditor_;
        _factory = msg.sender;
        FHE.setCoprocessor(ZamaConfig.getEthereumCoprocessorConfig());
    }

    function revoker() external view returns (address) {
        return _revoker;
    }

    function auditor() external view returns (address) {
        return _auditor;
    }

    function factory() external view returns (address) {
        return _factory;
    }

    function revokedAt() external view returns (uint64) {
        return _revokedAt;
    }

    // ------------------------------------------------------------------
    // 快照：受益人 / 审计员（或工厂代审计员）生成，结果授权给受益人和审计员
    // ------------------------------------------------------------------

    function snapshot(address token) external {
        address sender = msg.sender;
        address auditor_ = _auditor;
        require(
            sender == owner() || (auditor_ != address(0) && (sender == auditor_ || sender == _factory)),
            ShadowVestingUnauthorizedViewer(sender)
        );

        uint48 nowTs = uint48(block.timestamp);
        euint128 totalAllocation = vestedAmount(token, uint48(end())); // timestamp >= end => 全部
        euint128 vested = vestedAmount(token, nowTs);
        euint128 alreadyReleased = released(token);

        ebool hasReleasable = FHE.ge(vested, alreadyReleased);
        euint128 releasableNow = FHE.select(hasReleasable, FHE.sub(vested, alreadyReleased), FHE.asEuint128(0));

        _snapshots[token] = Snapshot(
            _persist(totalAllocation),
            _persist(vested),
            _persist(releasableNow),
            _persist(alreadyReleased),
            uint64(nowTs)
        );
        emit SnapshotUpdated(token, sender, uint64(nowTs));
    }

    function snapshotOf(
        address token
    )
        external
        view
        returns (euint128 totalAllocation, euint128 vested, euint128 releasable_, euint128 released_, uint64 timestamp)
    {
        Snapshot storage s = _snapshots[token];
        return (s.totalAllocation, s.vested, s.releasable, s.released, s.timestamp);
    }

    // ------------------------------------------------------------------
    // 撤销：只收回"截至此刻尚未解锁"的部分
    // ------------------------------------------------------------------

    function revoke(address token) external nonReentrant {
        address revoker_ = _revoker;
        require(revoker_ != address(0), ShadowVestingNotRevocable());
        require(msg.sender == revoker_, ShadowVestingUnauthorizedRevoker(msg.sender));
        require(_revokedAt == 0, ShadowVestingAlreadyRevoked());

        uint48 nowTs = uint48(block.timestamp);
        euint128 total = vestedAmount(token, uint48(end()));
        euint128 vested = vestedAmount(token, nowTs);

        ebool hasUnvested = FHE.gt(total, vested);
        euint64 unvested = FHE.asEuint64(FHE.select(hasUnvested, FHE.sub(total, vested), FHE.asEuint128(0)));

        _revokedAt = uint64(nowTs);

        FHE.allowTransient(unvested, token);
        // ERC7984 把 returned 授权给 from(本钱包)、to(revoker)、token；本钱包再授权给审计员
        euint64 returned = IERC7984(token).confidentialTransfer(revoker_, unvested);
        if (_auditor != address(0) && FHE.isInitialized(returned)) FHE.allow(returned, _auditor);
        emit VestingRevoked(token, returned, uint64(nowTs));
    }

    function _vestingSchedule(
        euint128 totalAllocation,
        uint48 timestamp
    ) internal virtual override returns (euint128) {
        if (_revokedAt != 0) return totalAllocation;
        return super._vestingSchedule(totalAllocation, timestamp);
    }

    /// @dev 未初始化句柄（例如开始前的 vested、从未领取的 released）先变成真正的加密 0，
    ///      否则无法对其 FHE.allow；然后授权给本合约、受益人、审计员。
    function _persist(euint128 handle) private returns (euint128) {
        if (!FHE.isInitialized(handle)) handle = FHE.asEuint128(0);
        FHE.allowThis(handle);
        FHE.allow(handle, owner());
        if (_auditor != address(0)) FHE.allow(handle, _auditor);
        return handle;
    }
}
