// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {VestingWalletConfidentialFactory} from "@openzeppelin/confidential-contracts/finance/VestingWalletConfidentialFactory.sol";
import {ShadowVestingWallet} from "./ShadowVestingWallet.sol";

/// @title ShadowVestingFactory —— 克隆部署 + 批量加密注资
/// @dev 基于 OZ v0.5.3 VestingWalletConfidentialFactory：
///   - 钱包地址 = CREATE2(keccak256(initArgs))，可在注资前预测
///   - batchFundVestingWalletConfidential 用 confidentialTransferFrom(msg.sender -> 钱包)，
///     所以项目方必须先在保密代币上 setOperator(factory, until)
///   - 加密金额必须以 factory 地址为目标合约、项目方地址为用户来生成（一个 inputProof 覆盖整批）
///
/// initArgs = abi.encode(address beneficiary, uint48 start, uint48 duration, uint48 cliffSeconds, address revoker)
///   revoker = address(0) 表示不可撤销
contract ShadowVestingFactory is VestingWalletConfidentialFactory, ZamaEthereumConfig {
    error ShadowVestingInvalidInitArgs();

    /// @notice 前端 / 脚本编码 initArgs 的参考实现
    function encodeInitArgs(
        address beneficiary,
        uint48 startTimestamp,
        uint48 durationSeconds,
        uint48 cliffSeconds,
        address revoker
    ) external pure returns (bytes memory) {
        return abi.encode(beneficiary, startTimestamp, durationSeconds, cliffSeconds, revoker);
    }

    /// @notice 一笔交易：不存在的钱包先克隆创建，再统一加密注资
    /// @dev 单笔交易的 FHE 运算量有上限，前端按批切分（建议先 5–10 个/批，在 Sepolia 上实测后再调）。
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

    function _deployVestingWalletImplementation() internal virtual override returns (address) {
        return address(new ShadowVestingWallet());
    }

    function _validateVestingWalletInitArgs(bytes memory initArgs) internal virtual override {
        (address beneficiary, , uint48 durationSeconds, uint48 cliffSeconds, ) = abi.decode(
            initArgs,
            (address, uint48, uint48, uint48, address)
        );
        require(beneficiary != address(0) && cliffSeconds <= durationSeconds, ShadowVestingInvalidInitArgs());
    }

    function _initializeVestingWallet(address vestingWalletAddress, bytes calldata initArgs) internal virtual override {
        _validateVestingWalletInitArgs(initArgs);
        (address beneficiary, uint48 start, uint48 duration, uint48 cliffSeconds, address revoker) = abi.decode(
            initArgs,
            (address, uint48, uint48, uint48, address)
        );
        ShadowVestingWallet(vestingWalletAddress).initialize(beneficiary, start, duration, cliffSeconds, revoker);
    }
}
