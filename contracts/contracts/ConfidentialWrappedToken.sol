// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @title ConfidentialWrappedToken —— 把明文 ERC-20 1:1 包装成 ERC-7984 保密代币
/// @dev 基于 @openzeppelin/confidential-contracts v0.5.3 的 ERC7984ERC20Wrapper，未改动任何逻辑。
///
/// 精度换算（由 OZ 构造函数自动完成）：
///   - 底层 decimals > 6 时：decimals() = 6，rate() = 10 ** (底层decimals - 6)
///     例：18 位的 ERC-20 => rate = 1e12，wrap(1e18) 得到 1_000_000（= 1.000000 个保密代币）
///   - 底层 decimals <= 6 时：decimals() 与底层一致，rate() = 1
///   - wrap 时不足 rate 的零头不会被转入（amount - amount % rate）
///
/// ACL（由 OZ ERC7984._update 处理）：
///   - 新余额句柄：allowThis + allow(持有人)
///   - wrap 返回的 transferred 句柄：allowTransient(msg.sender)，仅本交易内有效
///   因此出资方 wrap 到 Vesting 钱包后，出资方本人无法再解密钱包余额 —— 这正是"暗箱"效果。
contract ConfidentialWrappedToken is ERC7984ERC20Wrapper, ZamaEthereumConfig {
    constructor(
        IERC20 underlying_,
        string memory name_,
        string memory symbol_,
        string memory contractURI_
    ) ERC7984(name_, symbol_, contractURI_) ERC7984ERC20Wrapper(underlying_) {}
}
