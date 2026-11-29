// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @dev 仅用于验证工程编译和测试链路。
contract EnvironmentCheck {
    function value() external pure returns (uint256) {
        return 42;
    }
}
