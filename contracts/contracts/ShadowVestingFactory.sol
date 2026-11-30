// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {VestingWalletConfidentialFactory} from "@openzeppelin/confidential-contracts/finance/VestingWalletConfidentialFactory.sol";
import {ShadowVestingWallet} from "./ShadowVestingWallet.sol";

/// @title ShadowVestingFactory —— 克隆部署 + 批量加密注资 + 审计员批量快照
/// @dev 基于 OZ v0.5.3 VestingWalletConfidentialFactory：
///   - 钱包地址 = CREATE2(keccak256(initArgs))，可在注资前预测
///   - 注资用 confidentialTransferFrom(msg.sender -> 钱包)，项目方须先 setOperator(factory, until)
///   - 加密金额以 factory 为目标合约、项目方为用户生成（一个 inputProof 覆盖整批）
///
/// initArgs = abi.encode(address beneficiary, uint48 start, uint48 duration, uint48 cliffSeconds,
///                       address revoker, address auditor)
///   revoker = 0 不可撤销；auditor = 0 没有审计员
contract ShadowVestingFactory is VestingWalletConfidentialFactory, ZamaEthereumConfig {
    error ShadowVestingInvalidInitArgs();
    error ShadowVestingNotAuditor(address wallet, address caller);
    error ShadowVestingForeignWallet(address wallet);

    function encodeInitArgs(
        address beneficiary,
        uint48 startTimestamp,
        uint48 durationSeconds,
        uint48 cliffSeconds,
        address revoker,
        address auditor
    ) external pure returns (bytes memory) {
        return abi.encode(beneficiary, startTimestamp, durationSeconds, cliffSeconds, revoker, auditor);
    }

    /// @notice 一笔交易：不存在的钱包先克隆创建，再统一加密注资（实测每个新钱包约 2.3M gas，建议 5 个/批）
    function batchCreateAndFund(
        address token,
        VestingPlan[] calldata vestingPlans,
        bytes calldata inputProof
    ) external returns (address[] memory wallets) {
        uint256 n = vestingPlans.length;
        wallets = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            address predicted = predictVestingWalletConfidential(vestingPlans[i].initArgs);
            if (predicted.code.length == 0) {
                createVestingWalletConfidential(vestingPlans[i].initArgs);
            }
            wallets[i] = predicted;
        }
        batchFundVestingWalletConfidential(token, vestingPlans, inputProof);
    }

    /// @notice 审计员一笔交易为多个钱包生成快照；每个钱包都必须由本工厂创建且审计员是调用者
    function auditSnapshot(address token, address[] calldata wallets) external {
        for (uint256 i = 0; i < wallets.length; i++) {
            ShadowVestingWallet w = ShadowVestingWallet(wallets[i]);
            require(w.factory() == address(this), ShadowVestingForeignWallet(wallets[i]));
            require(w.auditor() == msg.sender, ShadowVestingNotAuditor(wallets[i], msg.sender));
            w.snapshot(token);
        }
    }

    function _deployVestingWalletImplementation() internal virtual override returns (address) {
        return address(new ShadowVestingWallet());
    }

    function _validateVestingWalletInitArgs(bytes memory initArgs) internal virtual override {
        (address beneficiary, , uint48 durationSeconds, uint48 cliffSeconds, , ) = abi.decode(
            initArgs,
            (address, uint48, uint48, uint48, address, address)
        );
        require(beneficiary != address(0) && cliffSeconds <= durationSeconds, ShadowVestingInvalidInitArgs());
    }

    function _initializeVestingWallet(address vestingWalletAddress, bytes calldata initArgs) internal virtual override {
        _validateVestingWalletInitArgs(initArgs);
        (
            address beneficiary,
            uint48 start,
            uint48 duration,
            uint48 cliffSeconds,
            address revoker,
            address auditor
        ) = abi.decode(initArgs, (address, uint48, uint48, uint48, address, address));
        ShadowVestingWallet(vestingWalletAddress).initialize(beneficiary, start, duration, cliffSeconds, revoker, auditor);
    }
}
