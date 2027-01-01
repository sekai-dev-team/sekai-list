"""HTTP surface for the real Linear workspace integration.

Local accounts bind one validated Linear identity. The random session token
is sent through the ``X-Shixu-Session`` header; no server-side default Linear key exists. All
upstream calls go through the typed clients in :mod:`app.linear`; no operation
accepts a caller-supplied GraphQL document or field map.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from functools import partial
from uuid import UUID

import httpx
from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

from app import go_store
from app.linear import (
    Comment,
    Connection,
    Issue,
    Label,
    LinearConfigurationError,
    LinearError,
    LinearGraphQLError,
    LinearHTTPError,
    LinearInputError,
    LinearTransportError,
    LinearWorkspaceMismatchError,
    LinearWriteClient,
    Project,
    Team,
    TeamPage,
    User,
    Viewer,
    WorkflowState,
)
from app.linear_session import (
    DEFAULT_SESSION_TTL_SECONDS,
    AccountConflict,
    AttemptsExceeded,
    InvalidCredentials,
    LinearSession,
    LinearSessionStore,
    account_store,
)
from app.settings import get_settings

SESSION_HEADER = "X-Shixu-Session"
AUTH_REQUIRED_DETAIL = "Authentication required."
INVALID_API_KEY_DETAIL = "Invalid Linear API key."
MAX_API_KEY_LENGTH = 4096


class LinearStatusOut(BaseModel):
    configured: bool
    workspace_id: str | None


class ViewerOut(BaseModel):
    id: str
    name: str | None
    email: str | None
    workspace_id: str


class TeamOut(BaseModel):
    id: str
    key: str
    name: str


class TeamsPageOut(BaseModel):
    teams: list[TeamOut]
    has_next_page: bool
    end_cursor: str | None


class StateOut(BaseModel):
    id: str
    name: str
    type: str
    color: str | None = None


class StatesPageOut(BaseModel):
    states: list[StateOut]
    has_next_page: bool
    end_cursor: str | None


class LabelOut(BaseModel):
    id: str
    name: str
    color: str | None = None
    team_id: str | None = None
    is_group: bool = False
    parent_id: str | None = None
    group_type: str | None = None


class LabelsPageOut(BaseModel):
    labels: list[LabelOut]
    has_next_page: bool
    end_cursor: str | None


class UserOut(BaseModel):
    id: str
    name: str | None
    email: str | None
    active: bool = True
    guest: bool = False
    is_me: bool = False
    is_assignable: bool = False
    supports_agent_sessions: bool = False
    app: bool = False


class UsersPageOut(BaseModel):
    users: list[UserOut]
    has_next_page: bool
    end_cursor: str | None


class ProjectOut(BaseModel):
    id: str
    name: str
    color: str | None = None


class ProjectsPageOut(BaseModel):
    projects: list[ProjectOut]
    has_next_page: bool
    end_cursor: str | None


class IssueOut(BaseModel):
    id: str
    identifier: str
    title: str
    description: str | None
    state_id: str | None
    state_name: str | None
    state_type: str | None
    team_id: str | None
    assignee_id: str | None
    delegate_id: str | None
    parent_id: str | None
    priority: int | None
    due_date: str | None
    created_at: str | None
    updated_at: str | None
    url: str | None
    labels: list[LabelOut]
    project_id: str | None = None
    started_at: str | None = None
    completed_at: str | None = None
    sort_order: float | None = None
    blocked_by_ids: list[str] = []


class IssuesPageOut(BaseModel):
    issues: list[IssueOut]
    has_next_page: bool
    end_cursor: str | None


class IssueEnvelope(BaseModel):
    issue: IssueOut


class LabelEnvelope(BaseModel):
    label: LabelOut


class ProjectCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    team_id: str
    description: str | None = None
    color: str | None = None


class ProjectEnvelope(BaseModel):
    project: ProjectOut


class CommentOut(BaseModel):
    id: str
    body: str
    issue_id: str | None
    user_id: str | None
    user_name: str | None
    created_at: str | None
    updated_at: str | None


class CommentsPageOut(BaseModel):
    comments: list[CommentOut]
    has_next_page: bool
    end_cursor: str | None


class CommentEnvelope(BaseModel):
    comment: CommentOut


class DeleteOut(BaseModel):
    success: bool


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(pattern=r"^[a-zA-Z0-9_-]{3,32}$")
    password: SecretStr = Field(min_length=10, max_length=128)


class BindIn(LoginIn):
    api_key: SecretStr


class LoginOut(BaseModel):
    username: str
    token: str
    expires_in: int
    viewer: ViewerOut


class LogoutOut(BaseModel):
    success: bool


class IssueCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    team_id: str
    description: str | None = None
    state_id: str | None = None
    assignee_id: str | None = None
    delegate_id: str | None = None
    priority: int | None = Field(default=None, strict=True, ge=0, le=4)
    parent_id: str | None = None
    project_id: str | None = None
    label_ids: list[str] | None = None
    due_date: str | None = None


class IssueUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    description: str | None = None
    state_id: str | None = None
    assignee_id: str | None = None
    delegate_id: str | None = None
    parent_id: str | None = None
    project_id: str | None = None
    priority: int | None = Field(default=None, strict=True, ge=0, le=4)
    label_ids: list[str] | None = None
    due_date: str | None = None
    sort_order: float | None = None

    @model_validator(mode="after")
    def _require_at_least_one_field(self) -> IssueUpdateIn:
        if not self.model_fields_set:
            raise ValueError("At least one field must be provided.")
        return self


class CommentCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str
    id: str | None = None


class LabelCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    team_id: str | None = None
    parent_id: str | None = None
    is_group: bool = False
    group_type: str | None = None


class LabelUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    parent_id: str | None = None

    @model_validator(mode="after")
    def _require_at_least_one_field(self) -> LabelUpdateIn:
        if not self.model_fields_set:
            raise ValueError("At least one field must be provided.")
        return self


class DependenciesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    blocked_by_ids: list[str]


router = APIRouter(prefix="/api/v1/linear", tags=["linear"])


def _session_ttl_seconds(settings: object) -> int:
    ttl = getattr(settings, "linear_session_ttl_seconds", DEFAULT_SESSION_TTL_SECONDS)
    if type(ttl) is not int or ttl <= 0:
        return DEFAULT_SESSION_TTL_SECONDS
    return ttl


def _api_key_is_plausible(api_key: str) -> bool:
    return (
        isinstance(api_key, str)
        and 1 <= len(api_key) <= MAX_API_KEY_LENGTH
        and all(0x21 <= ord(char) <= 0x7E for char in api_key)
    )


def _store() -> LinearSessionStore:
    settings = get_settings()
    return account_store(settings.account_db, settings.account_key_file)


def require_session_token(
    x_shixu_session: str | None = Header(default=None, alias=SESSION_HEADER),
) -> str:
    if not x_shixu_session or len(x_shixu_session) > 512:
        raise HTTPException(status_code=401, detail=AUTH_REQUIRED_DETAIL)
    assert x_shixu_session is not None
    return x_shixu_session


def get_current_session(
    token: str = Depends(require_session_token),
) -> LinearSession:
    session = _store().resolve(token)
    if session is None:
        raise HTTPException(status_code=401, detail=AUTH_REQUIRED_DETAIL)
    settings = get_settings()
    # A session is only valid for the organization it was created for. A
    # workspace reconfiguration invalidates existing sessions rather
    # than silently opening a different organization.
    if getattr(settings, "linear_workspace_id", None) != session.workspace_id:
        _store().revoke(token)
        raise HTTPException(status_code=401, detail=AUTH_REQUIRED_DETAIL)
    return session


async def get_linear_client(
    session: LinearSession = Depends(get_current_session),
) -> AsyncIterator[LinearWriteClient]:
    async with httpx.AsyncClient() as client:
        yield LinearWriteClient(
            client,
            access_token=session.api_key,
            workspace_id=session.workspace_id,
        )


async def _fetch_login_viewer(api_key: str, workspace_id: str) -> Viewer:
    async with httpx.AsyncClient() as client:
        linear = LinearWriteClient(
            client,
            access_token=api_key,
            workspace_id=workspace_id,
        )
        return await linear.current_user()


def _login_error_detail(exc: LinearError) -> tuple[int, str]:
    if isinstance(exc, LinearHTTPError):
        if exc.status_code in (401, 403):
            return 401, INVALID_API_KEY_DETAIL
        if exc.status_code == 429:
            return 503, "Linear API rate limit reached; try again later."
        return 502, "Linear API request failed."
    if isinstance(exc, LinearConfigurationError):
        return 503, "Linear is not configured correctly."
    if isinstance(exc, LinearWorkspaceMismatchError):
        return 403, "Linear workspace validation failed."
    if isinstance(exc, LinearTransportError):
        return 504, "Linear API is unreachable."
    if isinstance(exc, LinearGraphQLError):
        return 502, "Linear API rejected the request."
    return 502, "Linear API request failed."


def _linear_error_detail(exc: LinearError) -> tuple[int, str]:
    if isinstance(exc, LinearConfigurationError):
        return 503, "Linear is not configured correctly."
    if isinstance(exc, LinearInputError):
        # Adapter input errors are fixed, caller-safe messages.
        return 422, str(exc) or "Invalid Linear request."
    if isinstance(exc, LinearHTTPError):
        if exc.status_code == 401:
            # The stored personal key was revoked or is no longer accepted.
            # Returning 401 lets the client drop its session and ask for login.
            return 401, "Linear authentication failed or access was denied."
        if exc.status_code == 403:
            return 502, "Linear authentication failed or access was denied."
        if exc.status_code == 429:
            return 503, "Linear API rate limit reached; try again later."
        return 502, "Linear API request failed."
    if isinstance(exc, LinearWorkspaceMismatchError):
        return 502, "Linear workspace validation failed."
    if isinstance(exc, LinearTransportError):
        return 504, "Linear API is unreachable."
    if isinstance(exc, LinearGraphQLError):
        return 502, "Linear API rejected the request."
    return 502, "Linear API request failed."


def linear_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, LinearError):
        return JSONResponse(
            status_code=500, content={"detail": "Internal server error."}
        )
    status_code, detail = _linear_error_detail(exc)
    return JSONResponse(status_code=status_code, content={"detail": detail})


def _viewer_out(viewer: Viewer) -> ViewerOut:
    return ViewerOut(
        id=viewer.id,
        name=viewer.name,
        email=viewer.email,
        workspace_id=viewer.workspace_id,
    )


def _team_out(team: Team) -> TeamOut:
    return TeamOut(id=team.id, key=team.key, name=team.name)


def _state_out(state: WorkflowState) -> StateOut:
    return StateOut(
        id=state.id,
        name=state.name,
        type=state.type,
        color=state.color,
    )


def _label_out(label: Label) -> LabelOut:
    return LabelOut(
        id=label.id,
        name=label.name,
        color=label.color,
        team_id=label.team_id,
        is_group=label.is_group,
        parent_id=label.parent_id,
        group_type=label.group_type,
    )


def _project_out(project: Project) -> ProjectOut:
    return ProjectOut(id=project.id, name=project.name, color=project.color)


def _user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        name=user.name,
        email=user.email,
        active=user.active,
        guest=user.guest,
        is_me=user.is_me,
        is_assignable=user.is_assignable,
        supports_agent_sessions=user.supports_agent_sessions,
        app=user.app,
    )


def _issue_out(issue: Issue) -> IssueOut:
    return IssueOut(
        id=issue.id,
        identifier=issue.identifier,
        title=issue.title,
        description=issue.description,
        state_id=issue.state_id,
        state_name=issue.state_name,
        state_type=issue.state_type,
        team_id=issue.team_id,
        assignee_id=issue.assignee_id,
        delegate_id=issue.delegate_id,
        parent_id=issue.parent_id,
        priority=issue.priority,
        due_date=issue.due_date,
        created_at=issue.created_at,
        updated_at=issue.updated_at,
        url=issue.url,
        labels=[_label_out(label) for label in issue.labels],
        project_id=issue.project_id,
        started_at=issue.started_at,
        completed_at=issue.completed_at,
        sort_order=issue.sort_order,
        blocked_by_ids=list(issue.blocked_by_ids),
    )


def _comment_out(comment: Comment) -> CommentOut:
    return CommentOut(
        id=comment.id,
        body=comment.body,
        issue_id=comment.issue_id,
        user_id=comment.user_id,
        user_name=comment.user_name,
        created_at=comment.created_at,
        updated_at=comment.updated_at,
    )


def _teams_page_out(page: TeamPage) -> TeamsPageOut:
    return TeamsPageOut(
        teams=[_team_out(team) for team in page.teams],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


def _states_page_out(page: Connection[WorkflowState]) -> StatesPageOut:
    return StatesPageOut(
        states=[_state_out(state) for state in page.nodes],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


def _labels_page_out(page: Connection[Label]) -> LabelsPageOut:
    return LabelsPageOut(
        labels=[_label_out(label) for label in page.nodes],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


def _projects_page_out(page: Connection[Project]) -> ProjectsPageOut:
    return ProjectsPageOut(
        projects=[_project_out(project) for project in page.nodes],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


def _users_page_out(page: Connection[User]) -> UsersPageOut:
    return UsersPageOut(
        users=[_user_out(user) for user in page.nodes],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


@router.get("/status", response_model=LinearStatusOut)
def linear_status() -> LinearStatusOut:
    """Public configuration probe; never exposes or uses a server-side key."""
    settings = get_settings()
    workspace_id = getattr(settings, "linear_workspace_id", None)
    return LinearStatusOut(
        configured=bool(workspace_id),
        workspace_id=workspace_id if workspace_id else None,
    )


# Bound memory use for Argon2id even with simultaneous sign-ins.
_password_workers = CapacityLimiter(2)


async def _authenticate(payload: LoginIn, *, register: bool = False) -> LoginOut:
    settings = get_settings()
    workspace = settings.linear_workspace_id
    if not workspace:
        raise HTTPException(status_code=503, detail="Linear is not configured.")
    store = _store()
    name = payload.username.lower()
    password = payload.password.get_secret_value()
    binding = isinstance(payload, BindIn)
    try:
        store.check_rate(name)
        previous = (
            None
            if register
            else await to_thread.run_sync(
                store.verify, name, password, workspace, limiter=_password_workers
            )
        )
        if isinstance(payload, BindIn):
            api_key = payload.api_key.get_secret_value()
        else:
            assert previous is not None
            api_key = store.login_key(previous)
        if not _api_key_is_plausible(api_key):
            raise HTTPException(status_code=401, detail=INVALID_API_KEY_DETAIL)
        viewer = await _fetch_login_viewer(api_key, workspace)
        if viewer.workspace_id != workspace:
            raise HTTPException(
                status_code=403, detail="Linear workspace validation failed."
            )
        token, expires_in = await to_thread.run_sync(
            partial(
                store.create,
                username=name,
                viewer=viewer,
                api_key=api_key,
                password=password if register else None,
                previous=previous,
                rebind=binding and not register,
                ttl_seconds=_session_ttl_seconds(settings),
            ),
            limiter=_password_workers,
        )
    except InvalidCredentials:
        raise HTTPException(
            status_code=401, detail="Invalid username or password."
        ) from None
    except AccountConflict:
        raise HTTPException(
            status_code=409, detail="Account binding conflict."
        ) from None
    except AttemptsExceeded:
        raise HTTPException(
            status_code=429, detail="Too many login attempts."
        ) from None
    except LinearError as exc:
        status_code, detail = _login_error_detail(exc)
        raise HTTPException(status_code=status_code, detail=detail) from None
    return LoginOut(
        username=name, token=token, expires_in=expires_in, viewer=_viewer_out(viewer)
    )


@router.post("/register", response_model=LoginOut)
async def register_account(payload: BindIn) -> LoginOut:
    return await _authenticate(payload, register=True)


@router.post("/login", response_model=LoginOut)
async def linear_login(payload: LoginIn) -> LoginOut:
    return await _authenticate(payload)


@router.post("/rebind", response_model=LoginOut)
async def update_key(payload: BindIn) -> LoginOut:
    return await _authenticate(payload)


@router.post("/logout", response_model=LogoutOut)
def linear_logout(token: str = Depends(require_session_token)) -> LogoutOut:
    if not _store().revoke(token):
        raise HTTPException(status_code=401, detail=AUTH_REQUIRED_DETAIL)
    return LogoutOut(success=True)


@router.get("/viewer", response_model=ViewerOut)
async def linear_viewer(
    client: LinearWriteClient = Depends(get_linear_client),
) -> ViewerOut:
    return _viewer_out(await client.current_user())


@router.get("/teams", response_model=TeamsPageOut)
async def linear_teams(
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> TeamsPageOut:
    return _teams_page_out(await client.teams(page_size=page_size, after=after))


@router.get("/teams/{team_id}/states", response_model=StatesPageOut)
async def linear_team_states(
    team_id: str,
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> StatesPageOut:
    page = await client.team_states(team_id, page_size=page_size, after=after)
    return _states_page_out(page)


@router.get("/labels", response_model=LabelsPageOut)
async def linear_labels(
    team_id: str | None = None,
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> LabelsPageOut:
    return _labels_page_out(
        await client.labels(team_id=team_id, page_size=page_size, after=after)
    )


@router.get("/projects", response_model=ProjectsPageOut)
async def linear_projects(
    team_id: str | None = None,
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> ProjectsPageOut:
    page = await client.projects(team_id=team_id, page_size=page_size, after=after)
    return _projects_page_out(page)


@router.post("/projects", response_model=ProjectEnvelope, status_code=201)
async def linear_create_project(
    payload: ProjectCreateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> ProjectEnvelope:
    project = await client.create_project(
        name=payload.name,
        team_id=payload.team_id,
        description=payload.description,
        color=payload.color,
    )
    return ProjectEnvelope(project=_project_out(project))


@router.post("/labels", response_model=LabelEnvelope, status_code=201)
async def linear_create_label(
    payload: LabelCreateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> LabelEnvelope:
    label = await client.create_label(
        payload.name,
        team_id=payload.team_id,
        parent_id=payload.parent_id,
        is_group=payload.is_group,
        group_type=payload.group_type,
    )
    return LabelEnvelope(label=_label_out(label))


@router.patch("/labels/{label_id}", response_model=LabelEnvelope)
async def linear_update_label(
    label_id: str,
    payload: LabelUpdateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> LabelEnvelope:
    label = await client.update_label(
        label_id,
        **payload.model_dump(exclude_unset=True),
    )
    return LabelEnvelope(label=_label_out(label))


@router.post("/labels/{label_id}/archive", response_model=LabelEnvelope)
async def linear_archive_label(
    label_id: str,
    client: LinearWriteClient = Depends(get_linear_client),
) -> LabelEnvelope:
    label = await client.archive_label(label_id)
    return LabelEnvelope(label=_label_out(label))


@router.get("/users", response_model=UsersPageOut)
async def linear_users(
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> UsersPageOut:
    return _users_page_out(await client.users(page_size=page_size, after=after))


@router.get("/issues", response_model=IssuesPageOut)
async def linear_issues(
    team_id: str | None = None,
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> IssuesPageOut:
    page = await client.issues(team_id=team_id, page_size=page_size, after=after)
    return IssuesPageOut(
        issues=[_issue_out(issue) for issue in page.issues],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


@router.post("/issues", response_model=IssueEnvelope, status_code=201)
async def linear_create_issue(
    payload: IssueCreateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> IssueEnvelope:
    issue = await client.create_issue(
        title=payload.title,
        team_id=payload.team_id,
        description=payload.description,
        state_id=payload.state_id,
        assignee_id=payload.assignee_id,
        delegate_id=payload.delegate_id,
        priority=payload.priority,
        parent_id=payload.parent_id,
        project_id=payload.project_id,
        label_ids=payload.label_ids,
        due_date=payload.due_date,
    )
    return IssueEnvelope(issue=_issue_out(issue))


@router.patch("/issues/{issue_id}", response_model=IssueEnvelope)
async def linear_update_issue(
    issue_id: str,
    payload: IssueUpdateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> IssueEnvelope:
    issue = await client.update_issue(
        issue_id,
        **payload.model_dump(exclude_unset=True),
    )
    return IssueEnvelope(issue=_issue_out(issue))


@router.put("/issues/{issue_id}/dependencies", response_model=IssueEnvelope)
async def linear_set_dependencies(
    issue_id: str,
    payload: DependenciesIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> IssueEnvelope:
    issue = await client.set_blocked_by(issue_id, payload.blocked_by_ids)
    return IssueEnvelope(issue=_issue_out(issue))


@router.delete("/issues/{issue_id}", response_model=DeleteOut)
async def linear_delete_issue(
    issue_id: str,
    client: LinearWriteClient = Depends(get_linear_client),
) -> DeleteOut:
    await client.delete_issue(issue_id)
    return DeleteOut(success=True)


@router.get("/issues/{issue_id}/comments", response_model=CommentsPageOut)
async def linear_comments(
    issue_id: str,
    page_size: int = Query(50, ge=1, le=100),
    after: str | None = None,
    client: LinearWriteClient = Depends(get_linear_client),
) -> CommentsPageOut:
    page = await client.comments(issue_id, page_size=page_size, after=after)
    return CommentsPageOut(
        comments=[_comment_out(comment) for comment in page.nodes],
        has_next_page=page.has_next_page,
        end_cursor=page.end_cursor,
    )


@router.post(
    "/issues/{issue_id}/comments",
    response_model=CommentEnvelope,
    status_code=201,
)
async def linear_create_comment(
    issue_id: str,
    payload: CommentCreateIn,
    client: LinearWriteClient = Depends(get_linear_client),
) -> CommentEnvelope:
    comment = await client.create_comment(
        issue_id,
        body=payload.body,
        id=payload.id,
    )
    return CommentEnvelope(comment=_comment_out(comment))


@router.get("/go/projects/{project}")
def read_binding(
    project: UUID, session: LinearSession = Depends(get_current_session)
) -> go_store.Binding:
    return go_store.binding(project, session)


@router.put("/go/projects/{project}")
def save_binding(
    project: UUID,
    value: go_store.Binding,
    session: LinearSession = Depends(get_current_session),
) -> go_store.Binding:
    return go_store.binding(project, session, value)


@router.get("/go/activity")
def read_activity(
    session: LinearSession = Depends(get_current_session),
) -> dict[str, dict[str, object]]:
    return go_store.activity(session)


@router.get("/go/events")
async def activity_events(
    token: str = Depends(require_session_token),
) -> StreamingResponse:
    session = get_current_session(token)
    socket = os.getenv("GO_CONTROLLER_SOCKET")
    if not socket:
        raise HTTPException(404)

    async def changes() -> AsyncIterator[str]:
        try:
            transport = httpx.AsyncHTTPTransport(uds=socket)
            async with (
                httpx.AsyncClient(transport=transport, timeout=35) as client,
                client.stream(
                    "POST",
                    "http://controller/events",
                    json=dict(workspace=session.workspace_id, owner=session.viewer_id),
                ) as response,
            ):
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if line and get_current_session(token) == session:
                        yield "data: refresh\n\n" if line == "change" else ": alive\n\n"
        except (HTTPException, httpx.HTTPError, OSError):
            return

    return StreamingResponse(
        changes(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
