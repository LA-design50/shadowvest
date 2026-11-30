// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {VestingWalletCliffConfidential} from "@openzeppelin/confidential-contracts/finance/VestingWalletCliffConfidential.sol";

/// @title ShadowVestingWallet —— 保密线性解锁钱包（克隆实现，带 cliff、受益人快照、可撤销）
/// @dev 基于 OZ v0.5.3 VestingWalletCliffConfidential，由 ShadowVestingFactory 以 EIP-1167 克隆部署。
///
/// 克隆注意：克隆不执行构造函数，ZamaEthereumConfig 构造函数里设置的协处理器配置不会生效，
///          所以 initialize() 里必须再调一次 FHE.setCoprocessor（与 OZ 官方 factory mock 一致）。
///
/// 密文条件一律用 FHE.select；`if` 只用于明文（时间戳、_revokedAt 标志）。
///
/// 已知限制（MVP）：
///   - 撤销是"整钱包"级别的，按单一代币设计；同一钱包放多种代币时只对 revoke 指定的那种做回收。
///   - 撤销后再转入本钱包的代币会被视为立即解锁。
///   - owner 变更后旧快照句柄仍对旧 owner 可见，新 owner 需重新 snapshot()。
contract ShadowVestingWallet is VestingWalletCliffConfidential, ZamaEthereumConfig {
    struct Snapshot {
        euint128 totalAllocation; // 历史总分配额 = 已释放 + 当前余额
        euint128 vested; // 截至 timestamp 已解锁（含已领取）
        euint128 releasable; // 截至 timestamp 可领取
        uint64 timestamp;
    }

    mapping(address token => Snapshot) private _snapshots;
    address private _revoker; // address(0) = 不可撤销
    uint64 private _revokedAt; // 0 = 未撤销

    event SnapshotUpdated(address indexed token, uint64 timestamp);
    event VestingRevoked(address indexed token, euint64 returnedAmount, uint64 revokedAt);

    error ShadowVestingNotRevocable();
    error ShadowVestingUnauthorizedRevoker(address caller);
    error ShadowVestingAlreadyRevoked();

    /// @dev 实现合约本身禁止初始化，只允许克隆被初始化
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address beneficiary,
        uint48 startTimestamp,
        uint48 durationSeconds,
        uint48 cliffSeconds,
        address revoker_
    ) external initializer {
        __VestingWalletCliffConfidential_init(beneficiary, startTimestamp, durationSeconds, cliffSeconds);
        _revoker = revoker_;
        FHE.setCoprocessor(ZamaConfig.getEthereumCoprocessorConfig());
    }

    function revoker() external view returns (address) {
        return _revoker;
    }

    function revokedAt() external view returns (uint64) {
        return _revokedAt;
    }

    // ------------------------------------------------------------------
    // 受益人快照
    // ------------------------------------------------------------------

    /// @notice 受益人生成一份自己可解密的解锁快照（前端"受益人视角"的数据源）
    function snapshot(address token) external onlyOwner {
        uint48 nowTs = uint48(block.timestamp);

        euint128 totalAllocation = vestedAmount(token, uint48(end())); // timestamp >= end => 全部
        euint128 vested = vestedAmount(token, nowTs);
        euint128 alreadyReleased = released(token);

        ebool hasReleasable = FHE.ge(vested, alreadyReleased);
        euint128 releasableNow = FHE.select(hasReleasable, FHE.sub(vested, alreadyReleased), FHE.asEuint128(0));

        address beneficiary = owner();
        _persist(totalAllocation, beneficiary);
        _persist(vested, beneficiary);
        _persist(releasableNow, beneficiary);

        _snapshots[token] = Snapshot(totalAllocation, vested, releasableNow, uint64(nowTs));
        emit SnapshotUpdated(token, uint64(nowTs));
    }

    function snapshotOf(
        address token
    ) external view returns (euint128 totalAllocation, euint128 vested, euint128 releasable_, uint64 timestamp) {
        Snapshot storage s = _snapshots[token];
        return (s.totalAllocation, s.vested, s.releasable, s.timestamp);
    }

    // ------------------------------------------------------------------
    // 撤销：只收回"截至此刻尚未解锁"的部分，已解锁未领取的仍归受益人
    // ------------------------------------------------------------------

    function revoke(address token) external nonReentrant {
        address revoker_ = _revoker;
        require(revoker_ != address(0), ShadowVestingNotRevocable());
        require(msg.sender == revoker_, ShadowVestingUnauthorizedRevoker(msg.sender));
        require(_revokedAt == 0, ShadowVestingAlreadyRevoked());

        uint48 nowTs = uint48(block.timestamp);
        euint128 total = vestedAmount(token, uint48(end()));
        euint128 vested = vestedAmount(token, nowTs);

        // unvested = total > vested ? total - vested : 0 —— 密文条件，必须 FHE.select
        ebool hasUnvested = FHE.gt(total, vested);
        euint64 unvested = FHE.asEuint64(FHE.select(hasUnvested, FHE.sub(total, vested), FHE.asEuint128(0)));

        // 先写状态再外部调用；写入后 _vestingSchedule 冻结：剩余余额全部视为已解锁
        _revokedAt = uint64(nowTs);

        FHE.allowTransient(unvested, token);
        // ERC7984 会把 returned 句柄授权给 from(本钱包)、to(revoker) 和 token，revoker 可解密回收额
        euint64 returned = IERC7984(token).confidentialTransfer(revoker_, unvested);
        emit VestingRevoked(token, returned, uint64(nowTs));
    }

    /// @dev 撤销后：总分配额 = 已释放 + 剩余余额 = 撤销时刻已解锁额，全部可领取
    function _vestingSchedule(
        euint128 totalAllocation,
        uint48 timestamp
    ) internal virtual override returns (euint128) {
        if (_revokedAt != 0) return totalAllocation; // 明文标志，可用 if
        return super._vestingSchedule(totalAllocation, timestamp);
    }

    /// @dev allowThis：合约后续可再授权（如 P1 审计员）且用户解密要求合约在 ACL 内；allow：受益人可解密
    function _persist(euint128 handle, address beneficiary) private {
        FHE.allowThis(handle);
        FHE.allow(handle, beneficiary);
    }
}
