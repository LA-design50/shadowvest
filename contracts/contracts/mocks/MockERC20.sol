// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockERC20 —— 仅用于本地 / 测试网 Demo 的明文底层代币（18 位小数）
/// @dev `mint` 和 `faucet` 对任何人开放，绝不能部署到主网。
contract MockERC20 is ERC20 {
    uint256 public constant FAUCET_AMOUNT = 10_000 ether; // 10,000 * 1e18

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    /// @notice 评审连上钱包即可领测试币
    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }

    /// @notice 测试 / 部署脚本用
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
