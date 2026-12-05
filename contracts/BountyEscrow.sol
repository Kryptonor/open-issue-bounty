// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Prototype: only the two assets supplied at deployment are accepted.
contract BountyEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        Pending,
        Open,
        Selected,
        Paid,
        Refunding,
        Refunded
    }

    struct Bounty {
        address creator;
        address reviewer;
        address token;
        uint64 submitDeadline;
        uint64 reviewDeadline;
        Status status;
        uint256 poolTotal;
        uint256 refundableRemaining;
        address winner;
        bytes32 mergeProof;
        string issueUrl;
        string acceptanceCriteria;
    }

    struct Submission {
        bool exists;
        string prUrl;
    }

    error InvalidInput();
    error InvalidState();
    error Unauthorized();
    error InvalidTime();
    error NotFound();

    address public immutable testToken;
    address public immutable wrappedEther;
    uint256 public bountyCount;
    mapping(uint256 => Bounty) private bounties;
    mapping(uint256 => mapping(address => uint256)) private contributions;
    mapping(uint256 => mapping(address => Submission)) private submissions;

    event BountyCreated(
        uint256 indexed id,
        address indexed creator,
        address indexed reviewer,
        address token,
        uint64 submitDeadline,
        uint64 reviewDeadline,
        uint256 amount,
        string issueUrl,
        string acceptanceCriteria
    );
    event ReviewAccepted(uint256 indexed id, address indexed reviewer);
    event BountyCancelled(uint256 indexed id, address indexed caller);
    event Contributed(
        uint256 indexed id,
        address indexed contributor,
        uint256 amount
    );
    event SolutionSubmitted(
        uint256 indexed id,
        address indexed developer,
        string prUrl
    );
    event WinnerSelected(
        uint256 indexed id,
        address indexed winner,
        bytes32 mergeProof
    );
    event RewardClaimed(
        uint256 indexed id,
        address indexed winner,
        uint256 amount
    );
    event RefundStarted(uint256 indexed id, address indexed caller);
    event RefundClaimed(
        uint256 indexed id,
        address indexed contributor,
        uint256 amount
    );

    constructor(address token_, address weth_) {
        if (
            token_ == address(0) ||
            weth_ == address(0) ||
            token_ == weth_ ||
            token_.code.length == 0 ||
            weth_.code.length == 0
        ) revert InvalidInput();
        testToken = token_;
        wrappedEther = weth_;
    }

    function createBounty(
        string calldata issueUrl,
        string calldata acceptanceCriteria,
        address reviewer,
        address token,
        uint64 submitDeadline,
        uint64 reviewDeadline,
        uint256 amount
    ) external nonReentrant returns (uint256 id) {
        if (
            reviewer == address(0) ||
            (token != testToken && token != wrappedEther) ||
            amount == 0 ||
            bytes(issueUrl).length == 0 ||
            bytes(issueUrl).length > 512 ||
            bytes(acceptanceCriteria).length > 1024
        ) revert InvalidInput();
        if (reviewer == msg.sender) revert InvalidInput();
        if (
            block.timestamp >= submitDeadline ||
            submitDeadline >= reviewDeadline
        ) revert InvalidTime();
        id = ++bountyCount;
        Bounty storage b = bounties[id];
        b.creator = msg.sender;
        b.reviewer = reviewer;
        b.token = token;
        b.submitDeadline = submitDeadline;
        b.reviewDeadline = reviewDeadline;
        b.poolTotal = amount;
        b.issueUrl = issueUrl;
        b.acceptanceCriteria = acceptanceCriteria;
        contributions[id][msg.sender] = amount;
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        _emitCreated(id, b);
    }

    function acceptReview(uint256 id) external {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Pending) revert InvalidState();
        if (msg.sender != b.reviewer) revert Unauthorized();
        if (block.timestamp >= b.submitDeadline) revert InvalidTime();
        b.status = Status.Open;
        emit ReviewAccepted(id, msg.sender);
    }

    function cancelPending(uint256 id) external {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Pending) revert InvalidState();
        if (msg.sender != b.creator && block.timestamp < b.submitDeadline)
            revert Unauthorized();
        b.status = Status.Refunding;
        b.refundableRemaining = b.poolTotal;
        emit BountyCancelled(id, msg.sender);
    }

    function contribute(uint256 id, uint256 amount) external nonReentrant {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Open) revert InvalidState();
        if (block.timestamp >= b.submitDeadline) revert InvalidTime();
        if (amount == 0) revert InvalidInput();
        contributions[id][msg.sender] += amount;
        b.poolTotal += amount;
        IERC20(b.token).safeTransferFrom(msg.sender, address(this), amount);
        emit Contributed(id, msg.sender, amount);
    }

    function submitSolution(uint256 id, string calldata prUrl) external {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Open) revert InvalidState();
        if (block.timestamp >= b.submitDeadline) revert InvalidTime();
        if (bytes(prUrl).length == 0 || bytes(prUrl).length > 512)
            revert InvalidInput();
        submissions[id][msg.sender] = Submission(true, prUrl);
        emit SolutionSubmitted(id, msg.sender, prUrl);
    }

    function selectWinner(
        uint256 id,
        address developer,
        bytes32 mergeProof
    ) external {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Open) revert InvalidState();
        if (msg.sender != b.reviewer) revert Unauthorized();
        if (
            block.timestamp < b.submitDeadline ||
            block.timestamp >= b.reviewDeadline
        ) revert InvalidTime();
        if (!submissions[id][developer].exists) revert InvalidInput();
        if (developer == b.reviewer) revert InvalidInput();
        if (mergeProof == bytes32(0)) revert InvalidInput();
        b.winner = developer;
        b.mergeProof = mergeProof;
        b.status = Status.Selected;
        emit WinnerSelected(id, developer, mergeProof);
    }

    function claimReward(uint256 id) external nonReentrant {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Selected) revert InvalidState();
        if (msg.sender != b.winner) revert Unauthorized();
        b.status = Status.Paid;
        IERC20(b.token).safeTransfer(msg.sender, b.poolTotal);
        emit RewardClaimed(id, msg.sender, b.poolTotal);
    }

    function startRefund(uint256 id) external {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Open) revert InvalidState();
        if (block.timestamp < b.reviewDeadline) revert InvalidTime();
        b.status = Status.Refunding;
        b.refundableRemaining = b.poolTotal;
        emit RefundStarted(id, msg.sender);
    }

    function claimRefund(uint256 id) external nonReentrant {
        Bounty storage b = _bounty(id);
        if (b.status != Status.Refunding) revert InvalidState();
        uint256 amount = contributions[id][msg.sender];
        if (amount == 0) revert InvalidInput();
        contributions[id][msg.sender] = 0;
        b.refundableRemaining -= amount;
        if (b.refundableRemaining == 0) b.status = Status.Refunded;
        IERC20(b.token).safeTransfer(msg.sender, amount);
        emit RefundClaimed(id, msg.sender, amount);
    }

    function getBounty(uint256 id) external view returns (Bounty memory) {
        return _bounty(id);
    }

    function getContribution(
        uint256 id,
        address account
    ) external view returns (uint256) {
        _bounty(id);
        return contributions[id][account];
    }

    function getSubmission(
        uint256 id,
        address account
    ) external view returns (Submission memory) {
        _bounty(id);
        return submissions[id][account];
    }

    function _bounty(uint256 id) private view returns (Bounty storage b) {
        if (id == 0 || id > bountyCount) revert NotFound();
        return bounties[id];
    }

    function _emitCreated(uint256 id, Bounty storage b) private {
        emit BountyCreated(
            id,
            b.creator,
            b.reviewer,
            b.token,
            b.submitDeadline,
            b.reviewDeadline,
            b.poolTotal,
            b.issueUrl,
            b.acceptanceCriteria
        );
    }
}
