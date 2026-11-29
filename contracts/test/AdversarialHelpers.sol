// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IWETH {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

contract RejectEther {
    function wrap(address weth) external payable {
        IWETH(weth).deposit{value: msg.value}();
    }

    function unwrap(address weth, uint256 amount) external {
        IWETH(weth).withdraw(amount);
    }

    receive() external payable {
        revert();
    }
}

contract ForceEther {
    constructor() payable {}
    function force(address payable target) external {
        selfdestruct(target);
    }
}

contract AdversarialToken is ERC20 {
    bool public failTransfers;
    address public target;
    bytes public payload;
    bool public reentrySucceeded;

    constructor() ERC20("Adversarial", "BAD") {}
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function configure(
        bool fail,
        address target_,
        bytes calldata payload_
    ) external {
        failTransfers = fail;
        target = target_;
        payload = payload_;
        reentrySucceeded = false;
    }

    function transfer(
        address to,
        uint256 amount
    ) public override returns (bool) {
        if (failTransfers) return false;
        if (target != address(0)) (reentrySucceeded, ) = target.call(payload);
        return super.transfer(to, amount);
    }

    function transferFrom(
        address from,
        address to,
        uint256 amount
    ) public override returns (bool) {
        if (failTransfers) return false;
        if (target != address(0)) (reentrySucceeded, ) = target.call(payload);
        return super.transferFrom(from, to, amount);
    }
}
