"""Pure Cyrus assignment policy. The caller supplies a fresh, trusted issue snapshot."""

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True, slots=True)
class Snapshot:
    workspace: str
    team: str
    issue: str
    revision: str
    assignee: str | None
    assignable: frozenset[str]
    closed: bool = False


@dataclass(frozen=True, slots=True)
class Proposal:
    workspace: str
    team: str
    issue: str
    revision: str
    candidate: str


def decide(
    current: Snapshot, proposal: Proposal
) -> Literal["wrong_scope", "closed", "claimed", "stale", "ineligible", "assign"]:
    """A decision is advisory. Any future writer must condition on the same revision."""
    if (current.workspace, current.team, current.issue) != (
        proposal.workspace,
        proposal.team,
        proposal.issue,
    ):
        return "wrong_scope"
    if current.closed:
        return "closed"
    if current.assignee is not None:
        return "claimed"
    if not current.revision or current.revision != proposal.revision:
        return "stale"
    if not proposal.candidate or proposal.candidate not in current.assignable:
        return "ineligible"
    return "assign"
