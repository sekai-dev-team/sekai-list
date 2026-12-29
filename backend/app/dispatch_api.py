"""Side-effect-free HTTP preview for the local Cyrus dispatch policy.

The request carries a caller-supplied issue snapshot and proposal. Both are
untrusted simulation input: this module never fetches a snapshot and never
performs an assignment. It only runs :func:`app.dispatch.decide` and returns
its advisory decision, with explicit simulation metadata in every response.
"""

from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    field_validator,
)

from app import dispatch

SIMULATION_NOTICE = (
    "本地派工预演：请求中的任务快照与提案是调用方提供的模拟输入，"
    "未经验证、不可信。结果仅为建议，未读取或修改 Linear 数据。"
)


def _check_identifier(value: str) -> str:
    if value.strip() != value:
        raise ValueError("must not have surrounding whitespace")
    if any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value):
        raise ValueError("must not contain control characters")
    return value


# Identifiers are opaque values, not prose. They are kept small, trimmed, and
# free of control characters so the preview stays predictable and bounded.
Identifier = Annotated[
    StrictStr,
    Field(min_length=1, max_length=128),
    AfterValidator(_check_identifier),
]


class SnapshotInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    workspace: Identifier
    team: Identifier
    issue: Identifier
    revision: Identifier
    assignee: Identifier | None
    assignable: Annotated[list[Identifier], Field(max_length=500)]
    closed: StrictBool

    @field_validator("assignable")
    @classmethod
    def _unique_assignable(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("must not contain duplicate entries")
        return value


class ProposalInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    workspace: Identifier
    team: Identifier
    issue: Identifier
    revision: Identifier
    candidate: Identifier


class DispatchPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    simulated: StrictBool
    snapshot: SnapshotInput
    proposal: ProposalInput

    @field_validator("simulated")
    @classmethod
    def _require_simulated_input(cls, value: bool) -> bool:
        if value is not True:
            raise ValueError("must be true; only simulated input is accepted")
        return value


Decision = Literal["wrong_scope", "closed", "claimed", "stale", "ineligible", "assign"]


class DispatchPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    decision: Decision
    simulated: Literal[True] = True
    input_trusted: Literal[False] = False
    side_effects: Literal[False] = False
    writes_performed: Literal[False] = False
    advisory: Literal[True] = True
    notice: str = SIMULATION_NOTICE


router = APIRouter(prefix="/api/v1", tags=["dispatch"])


@router.post(
    "/dispatch/preview",
    response_model=DispatchPreviewResponse,
    summary="本地派工预演（模拟输入，无副作用）",
    description=(
        "只运行本地派工规则并返回建议。必须显式提交 simulated=true；"
        "请求中的快照与提案均视为不可信的模拟输入。"
        "此接口不连接 Linear，不读取真实任务，也不执行任何写入或派工。"
    ),
)
def dispatch_preview(payload: DispatchPreviewRequest) -> DispatchPreviewResponse:
    snapshot = dispatch.Snapshot(
        workspace=payload.snapshot.workspace,
        team=payload.snapshot.team,
        issue=payload.snapshot.issue,
        revision=payload.snapshot.revision,
        assignee=payload.snapshot.assignee,
        assignable=frozenset(payload.snapshot.assignable),
        closed=payload.snapshot.closed,
    )
    proposal = dispatch.Proposal(
        workspace=payload.proposal.workspace,
        team=payload.proposal.team,
        issue=payload.proposal.issue,
        revision=payload.proposal.revision,
        candidate=payload.proposal.candidate,
    )
    decision = dispatch.decide(snapshot, proposal)
    return DispatchPreviewResponse(decision=decision)
