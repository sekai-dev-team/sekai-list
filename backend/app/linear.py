"""Linear GraphQL clients for a single authorized workspace.

Design constraints:

* The endpoint is a module constant. Callers cannot override it or supply a
  proxy URL, and every request is an absolute POST to the official endpoint.
* The pre-authenticated ``httpx.AsyncClient`` and token are injected by
  server-side code. There is no OAuth flow or token storage in this module.
* Personal API keys (``lin_api_...``) are sent as the Authorization value;
  other tokens are sent as an OAuth bearer token.
* Every read response must include the configured Linear organization. Its ID
  is checked before any viewer, team, issue, label, user, state, or comment
  data is parsed or returned.
* Only fixed read documents and fixed, explicitly modelled write mutations can
  be sent. There is no arbitrary GraphQL pass-through.
* Upstream messages, response bodies, and transport exceptions are replaced by
  short public errors so tokens or workspace data cannot leak through errors.
"""

from __future__ import annotations

import datetime as dt
import re
import uuid
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

import httpx

LINEAR_GRAPHQL_ENDPOINT = "https://api.linear.app/graphql"

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 100
MAX_IDENTIFIER_LENGTH = 128
MAX_CURSOR_LENGTH = 512
MAX_TOKEN_LENGTH = 4096
MAX_ITERATOR_PAGES = 1000
MAX_TITLE_LENGTH = 255
MAX_TEXT_LENGTH = 100000
MAX_LABEL_IDS = 100
_DUE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_REQUEST_TIMEOUT = httpx.Timeout(20.0, connect=5.0)
_WORKSPACE_ID_CHARS = frozenset(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
)


class LinearError(Exception):
    """Base adapter error. Its message is safe to expose to an API caller."""


class LinearConfigurationError(LinearError):
    pass


class LinearInputError(LinearError):
    pass


class LinearTransportError(LinearError):
    pass


class LinearHTTPError(LinearError):
    def __init__(self, status_code: int) -> None:
        self.status_code = status_code
        super().__init__(f"Linear API returned HTTP {status_code}.")


class LinearGraphQLError(LinearError):
    pass


class LinearResponseError(LinearError):
    pass


class LinearWorkspaceMismatchError(LinearError):
    pass


class LinearPaginationError(LinearError):
    pass


@dataclass(frozen=True, slots=True)
class Viewer:
    id: str
    name: str | None
    email: str | None
    workspace_id: str


@dataclass(frozen=True, slots=True)
class Team:
    id: str
    key: str
    name: str


@dataclass(frozen=True, slots=True)
class TeamPage:
    teams: tuple[Team, ...]
    has_next_page: bool
    end_cursor: str | None


@dataclass(frozen=True, slots=True)
class Label:
    id: str
    name: str
    color: str | None = None
    team_id: str | None = None
    is_group: bool = False
    parent_id: str | None = None
    archived_at: str | None = None
    group_type: str | None = None


@dataclass(frozen=True, slots=True)
class User:
    id: str
    name: str | None
    email: str | None
    active: bool = True
    guest: bool = False
    is_me: bool = False
    is_assignable: bool = False
    supports_agent_sessions: bool = False
    app: bool = False


@dataclass(frozen=True, slots=True)
class WorkflowState:
    id: str
    name: str
    type: str
    color: str | None = None


@dataclass(frozen=True, slots=True)
class Comment:
    id: str
    body: str
    issue_id: str | None
    user_id: str | None
    user_name: str | None
    created_at: str | None
    updated_at: str | None


_T = TypeVar("_T")


@dataclass(frozen=True, slots=True)
class Connection(Generic[_T]):
    nodes: tuple[_T, ...]
    has_next_page: bool
    end_cursor: str | None


@dataclass(frozen=True, slots=True)
class Project:
    id: str
    name: str
    color: str | None = None


@dataclass(frozen=True, slots=True)
class Issue:
    id: str
    identifier: str
    title: str
    state_id: str | None
    state_name: str | None
    state_type: str | None
    team_id: str | None
    assignee_id: str | None
    delegate_id: str | None
    parent_id: str | None
    priority: int | None
    updated_at: str | None
    description: str | None = None
    due_date: str | None = None
    created_at: str | None = None
    url: str | None = None
    labels: tuple[Label, ...] = ()
    started_at: str | None = None
    completed_at: str | None = None
    sort_order: float | None = None
    blocked_by_ids: tuple[str, ...] = ()
    project_id: str | None = None


@dataclass(frozen=True, slots=True)
class IssuePage:
    issues: tuple[Issue, ...]
    has_next_page: bool
    end_cursor: str | None


_VIEWER_QUERY = """
query ShixuViewer {
  organization { id }
  viewer { id name email }
}
"""

_TEAMS_QUERY = """
query ShixuTeams($first: Int!, $after: String) {
  organization { id }
  teams(first: $first, after: $after) {
    nodes { id key name }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_ISSUE_FIELDS = """
      id
      identifier
      title
      description
      priority
      dueDate
      createdAt
      updatedAt
      url
      state { id name type }
      team { id }
      assignee { id }
      delegate { id }
      parent { id }
      project { id }
      labels { nodes { id name color team { id } isGroup parent { id } archivedAt groupType } }
      startedAt
      completedAt
      sortOrder
      inverseRelations {
        nodes {
          id
          type
          issue { id }
        }
      }
"""

_ISSUES_QUERY = f"""
query ShixuIssues($first: Int!, $after: String, $filter: IssueFilter) {{
  organization {{ id }}
  issues(first: $first, after: $after, filter: $filter) {{
    nodes {{ {_ISSUE_FIELDS} }}
    pageInfo {{ hasNextPage endCursor }}
  }}
}}
"""

_ISSUE_QUERY = f"""
query ShixuIssue($id: String!) {{
  organization {{ id }}
  issue(id: $id) {{ {_ISSUE_FIELDS} }}
}}
"""

_ISSUE_RELATIONS_QUERY = """
query ShixuIssueRelations($id: String!) {
  organization { id }
  issue(id: $id) {
    inverseRelations {
      nodes {
        id
        type
        issue { id }
      }
    }
  }
}
"""

_LABELS_QUERY = """
query ShixuLabels($first: Int!, $after: String, $filter: IssueLabelFilter) {
  organization { id }
  issueLabels(first: $first, after: $after, filter: $filter) {
    nodes { id name color team { id } isGroup parent { id } archivedAt groupType }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_PROJECTS_QUERY = """
query ShixuProjects($first: Int!, $after: String, $filter: ProjectFilter) {
  organization { id }
  projects(first: $first, after: $after, filter: $filter) {
    nodes { id name color }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_USERS_QUERY = """
query ShixuUsers($first: Int!, $after: String) {
  organization { id }
  users(first: $first, after: $after) {
    nodes {
      id
      name
      email
      active
      guest
      isMe
      isAssignable
      supportsAgentSessions
      app
    }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_TEAM_STATES_QUERY = """
query ShixuTeamStates($first: Int!, $after: String, $teamId: ID!) {
  organization { id }
  workflowStates(
    first: $first
    after: $after
    filter: { team: { id: { eq: $teamId } } }
  ) {
    nodes { id name type color }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_COMMENTS_QUERY = """
query ShixuComments($first: Int!, $after: String, $filter: CommentFilter) {
  organization { id }
  comments(first: $first, after: $after, filter: $filter) {
    nodes {
      id
      body
      issueId
      createdAt
      updatedAt
      user { id name }
    }
    pageInfo { hasNextPage endCursor }
  }
}
"""

# A defensive allow-list: only these fixed read documents can reach the
# network. A future edit must add new documents here explicitly.
_READ_ONLY_QUERIES = frozenset(
    {
        _VIEWER_QUERY,
        _TEAMS_QUERY,
        _ISSUES_QUERY,
        _ISSUE_QUERY,
        _ISSUE_RELATIONS_QUERY,
        _LABELS_QUERY,
        _PROJECTS_QUERY,
        _USERS_QUERY,
        _TEAM_STATES_QUERY,
        _COMMENTS_QUERY,
    }
)


def _validate_token(token: Any) -> str:
    if (
        not isinstance(token, str)
        or not 1 <= len(token) <= MAX_TOKEN_LENGTH
        or any(not 0x21 <= ord(char) <= 0x7E for char in token)
    ):
        raise LinearConfigurationError("Linear adapter configuration is invalid.")
    return token


def _validate_workspace_id(workspace_id: Any) -> str:
    if (
        not isinstance(workspace_id, str)
        or not 1 <= len(workspace_id) <= MAX_IDENTIFIER_LENGTH
        or workspace_id[0] in "_-"
        or any(char not in _WORKSPACE_ID_CHARS for char in workspace_id)
    ):
        raise LinearConfigurationError("Linear adapter configuration is invalid.")
    return workspace_id


def _validate_identifier(value: Any, *, name: str) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value) <= MAX_IDENTIFIER_LENGTH
        or value.strip() != value
        or any(char.isspace() for char in value)
        or any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value)
    ):
        raise LinearInputError(f"Invalid Linear {name}.")
    return value


def _validate_cursor(cursor: Any) -> str | None:
    if cursor is None:
        return None
    if (
        not isinstance(cursor, str)
        or not 1 <= len(cursor) <= MAX_CURSOR_LENGTH
        or cursor.strip() != cursor
        or any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in cursor)
    ):
        raise LinearInputError("Invalid Linear pagination cursor.")
    return cursor


def _validate_page_size(page_size: Any) -> int:
    if type(page_size) is not int or not 1 <= page_size <= MAX_PAGE_SIZE:
        raise LinearInputError("Invalid Linear page size.")
    return page_size


def _validate_max_pages(max_pages: Any) -> int:
    if type(max_pages) is not int or not 1 <= max_pages <= MAX_ITERATOR_PAGES:
        raise LinearInputError("Invalid Linear pagination limit.")
    return max_pages


def _require_mapping(value: Any, *, name: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise LinearResponseError(f"Linear API returned an invalid {name}.")
    return value


def _require_str(value: Mapping[str, Any], key: str) -> str:
    item = value.get(key)
    if not isinstance(item, str) or not item:
        raise LinearResponseError("Linear API returned an invalid response.")
    return item


def _optional_str(value: Mapping[str, Any], key: str) -> str | None:
    item = value.get(key)
    if item is None:
        return None
    if not isinstance(item, str):
        raise LinearResponseError("Linear API returned an invalid response.")
    return item


def _optional_nested_id(value: Mapping[str, Any], key: str) -> str | None:
    item = value.get(key)
    if item is None:
        return None
    nested = _require_mapping(item, name="relation")
    return _require_str(nested, "id")


def _optional_bool(value: Mapping[str, Any], key: str, default: bool) -> bool:
    item = value.get(key)
    if item is None:
        return default
    if type(item) is not bool:
        raise LinearResponseError("Linear API returned an invalid response.")
    return item


def _optional_float(value: Mapping[str, Any], key: str) -> float | None:
    item = value.get(key)
    if item is None:
        return None
    if type(item) not in (int, float):
        raise LinearResponseError("Linear API returned an invalid response.")
    return float(item)


def _parse_team(node: Any) -> Team:
    item = _require_mapping(node, name="team")
    return Team(
        id=_require_str(item, "id"),
        key=_require_str(item, "key"),
        name=_require_str(item, "name"),
    )


def _parse_label(node: Any) -> Label:
    item = _require_mapping(node, name="label")
    return Label(
        id=_require_str(item, "id"),
        name=_require_str(item, "name"),
        color=_optional_str(item, "color"),
        team_id=_optional_nested_id(item, "team"),
        is_group=_optional_bool(item, "isGroup", False),
        parent_id=_optional_nested_id(item, "parent"),
        archived_at=_optional_str(item, "archivedAt"),
        group_type=_optional_str(item, "groupType"),
    )


def _parse_project(node: Any) -> Project:
    item = _require_mapping(node, name="project")
    return Project(
        id=_require_str(item, "id"),
        name=_require_str(item, "name"),
        color=_optional_str(item, "color"),
    )


def _parse_user(node: Any) -> User:
    item = _require_mapping(node, name="user")
    return User(
        id=_require_str(item, "id"),
        name=_optional_str(item, "name"),
        email=_optional_str(item, "email"),
        active=_optional_bool(item, "active", True),
        guest=_optional_bool(item, "guest", False),
        is_me=_optional_bool(item, "isMe", False),
        is_assignable=_optional_bool(item, "isAssignable", False),
        supports_agent_sessions=_optional_bool(item, "supportsAgentSessions", False),
        app=_optional_bool(item, "app", False),
    )


def _parse_state(node: Any) -> WorkflowState:
    item = _require_mapping(node, name="workflow state")
    return WorkflowState(
        id=_require_str(item, "id"),
        name=_require_str(item, "name"),
        type=_require_str(item, "type"),
        color=_optional_str(item, "color"),
    )


def _parse_comment(node: Any) -> Comment:
    item = _require_mapping(node, name="comment")
    user = item.get("user")
    if user is None:
        user_id = user_name = None
    else:
        user_item = _require_mapping(user, name="comment user")
        user_id = _require_str(user_item, "id")
        user_name = _optional_str(user_item, "name")
    return Comment(
        id=_require_str(item, "id"),
        body=_require_str(item, "body"),
        issue_id=_optional_str(item, "issueId"),
        user_id=user_id,
        user_name=user_name,
        created_at=_optional_str(item, "createdAt"),
        updated_at=_optional_str(item, "updatedAt"),
    )


def _parse_issue(node: Any) -> Issue:
    item = _require_mapping(node, name="issue")

    state = item.get("state")
    if state is None:
        state_id = state_name = state_type = None
    else:
        state_mapping = _require_mapping(state, name="state")
        state_id = _optional_str(state_mapping, "id")
        state_name = _optional_str(state_mapping, "name")
        state_type = _optional_str(state_mapping, "type")

    priority = item.get("priority")
    if priority is not None and type(priority) is not int:
        raise LinearResponseError("Linear API returned an invalid response.")

    labels_node = item.get("labels")
    if labels_node is None:
        labels: tuple[Label, ...] = ()
    else:
        labels_mapping = _require_mapping(labels_node, name="labels")
        label_nodes = labels_mapping.get("nodes")
        if not isinstance(label_nodes, list):
            raise LinearResponseError("Linear API returned an invalid response.")
        labels = tuple(
            label
            for label in (_parse_label(label) for label in label_nodes)
            if label.archived_at is None and not label.is_group
        )

    blocked_by_ids: list[str] = []
    relations_node = item.get("inverseRelations")
    if relations_node is not None:
        relations_mapping = _require_mapping(relations_node, name="inverse relations")
        relation_nodes = relations_mapping.get("nodes")
        if not isinstance(relation_nodes, list):
            raise LinearResponseError("Linear API returned an invalid response.")
        for relation in relation_nodes:
            relation_mapping = _require_mapping(relation, name="issue relation")
            if _require_str(relation_mapping, "type") != "blocks":
                continue
            blocker_id = _optional_nested_id(relation_mapping, "issue")
            if blocker_id is not None and blocker_id not in blocked_by_ids:
                blocked_by_ids.append(blocker_id)

    return Issue(
        id=_require_str(item, "id"),
        identifier=_require_str(item, "identifier"),
        title=_require_str(item, "title"),
        state_id=state_id,
        state_name=state_name,
        state_type=state_type,
        team_id=_optional_nested_id(item, "team"),
        assignee_id=_optional_nested_id(item, "assignee"),
        delegate_id=_optional_nested_id(item, "delegate"),
        parent_id=_optional_nested_id(item, "parent"),
        priority=priority,
        updated_at=_optional_str(item, "updatedAt"),
        description=_optional_str(item, "description"),
        due_date=_optional_str(item, "dueDate"),
        created_at=_optional_str(item, "createdAt"),
        url=_optional_str(item, "url"),
        labels=labels,
        started_at=_optional_str(item, "startedAt"),
        completed_at=_optional_str(item, "completedAt"),
        sort_order=_optional_float(item, "sortOrder"),
        blocked_by_ids=tuple(blocked_by_ids),
        project_id=_optional_nested_id(item, "project"),
    )


def _parse_page_info(connection: Mapping[str, Any]) -> tuple[bool, str | None]:
    page_info = _require_mapping(connection.get("pageInfo"), name="page info")
    has_next_page = page_info.get("hasNextPage")
    if type(has_next_page) is not bool:
        raise LinearResponseError("Linear API returned an invalid response.")

    end_cursor = page_info.get("endCursor")
    if end_cursor is not None and not isinstance(end_cursor, str):
        raise LinearResponseError("Linear API returned an invalid response.")
    if end_cursor == "":
        end_cursor = None
    if has_next_page and end_cursor is None:
        raise LinearResponseError("Linear API returned incomplete pagination.")
    return has_next_page, end_cursor


def _parse_connection(
    data: Mapping[str, Any],
    key: str,
    parser: Callable[[Any], _T],
) -> Connection[_T]:
    connection = _require_mapping(data.get(key), name=f"{key} connection")
    nodes = connection.get("nodes")
    if not isinstance(nodes, list):
        raise LinearResponseError("Linear API returned an invalid response.")
    has_next_page, end_cursor = _parse_page_info(connection)
    return Connection(
        nodes=tuple(parser(node) for node in nodes),
        has_next_page=has_next_page,
        end_cursor=end_cursor,
    )


class LinearReadOnlyClient:
    """Workspace-scoped, read-only Linear GraphQL access.

    ``client`` must be a server-owned ``httpx.AsyncClient``; the adapter does
    not close it. The token is an already-authorized Linear personal API key
    (``lin_api_...``) or OAuth access token; obtaining and refreshing it is out
    of scope.
    """

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        access_token: str,
        workspace_id: str,
    ) -> None:
        if not isinstance(client, httpx.AsyncClient):
            raise LinearConfigurationError("Linear adapter configuration is invalid.")
        self._client = client
        self._access_token = _validate_token(access_token)
        self._workspace_id = _validate_workspace_id(workspace_id)
        authorization = (
            self._access_token
            if self._access_token.startswith("lin_api_")
            else f"Bearer {self._access_token}"
        )
        self._headers = {
            "Authorization": authorization,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    async def _post(self, query: str, variables: dict[str, Any]) -> Mapping[str, Any]:
        body = {"query": query, "variables": variables}
        try:
            response = await self._client.post(
                LINEAR_GRAPHQL_ENDPOINT,
                json=body,
                headers=self._headers,
                timeout=_REQUEST_TIMEOUT,
                follow_redirects=False,
            )
        except httpx.HTTPError:
            raise LinearTransportError("Linear API request failed.") from None

        if response.status_code != 200:
            raise LinearHTTPError(response.status_code)

        try:
            payload = response.json()
        except ValueError:
            raise LinearResponseError(
                "Linear API returned an invalid response."
            ) from None

        if not isinstance(payload, Mapping):
            raise LinearResponseError("Linear API returned an invalid response.")
        if payload.get("errors"):
            # GraphQL errors can echo input or internal details. Do not relay them.
            raise LinearGraphQLError("Linear API returned GraphQL errors.")

        data = payload.get("data")
        if not isinstance(data, Mapping):
            raise LinearResponseError("Linear API returned an invalid response.")
        return data

    async def _execute(
        self, query: str, variables: dict[str, Any]
    ) -> Mapping[str, Any]:
        if query not in _READ_ONLY_QUERIES:
            # Defense in depth: only the fixed read-only documents are sent.
            raise LinearConfigurationError("Linear adapter configuration is invalid.")

        data = await self._post(query, variables)
        organization = data.get("organization")
        if not isinstance(organization, Mapping):
            raise LinearResponseError("Linear API returned an invalid response.")
        organization_id = _require_str(organization, "id")
        if organization_id != self._workspace_id:
            # Reject before touching viewer/team/issue/label/comment data.
            raise LinearWorkspaceMismatchError("Linear workspace validation failed.")

        return data

    async def current_user(self) -> Viewer:
        data = await self._execute(_VIEWER_QUERY, {})
        viewer = _require_mapping(data.get("viewer"), name="viewer")
        return Viewer(
            id=_require_str(viewer, "id"),
            name=_optional_str(viewer, "name"),
            email=_optional_str(viewer, "email"),
            workspace_id=self._workspace_id,
        )

    async def teams(
        self,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> TeamPage:
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        data = await self._execute(
            _TEAMS_QUERY,
            {"first": page_size, "after": cursor},
        )
        connection = _require_mapping(data.get("teams"), name="team connection")
        nodes = connection.get("nodes")
        if not isinstance(nodes, list):
            raise LinearResponseError("Linear API returned an invalid response.")
        has_next_page, end_cursor = _parse_page_info(connection)
        return TeamPage(
            teams=tuple(_parse_team(node) for node in nodes),
            has_next_page=has_next_page,
            end_cursor=end_cursor,
        )

    async def issues(
        self,
        *,
        team_id: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> IssuePage:
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        if team_id is None:
            issue_filter = None
        else:
            checked_team_id = _validate_identifier(team_id, name="team ID")
            issue_filter = {"team": {"id": {"eq": checked_team_id}}}

        data = await self._execute(
            _ISSUES_QUERY,
            {"first": page_size, "after": cursor, "filter": issue_filter},
        )
        connection = _require_mapping(data.get("issues"), name="issue connection")
        nodes = connection.get("nodes")
        if not isinstance(nodes, list):
            raise LinearResponseError("Linear API returned an invalid response.")
        has_next_page, end_cursor = _parse_page_info(connection)
        return IssuePage(
            issues=tuple(_parse_issue(node) for node in nodes),
            has_next_page=has_next_page,
            end_cursor=end_cursor,
        )

    async def issue(self, issue_id: str) -> Issue:
        checked_issue_id = _validate_identifier(issue_id, name="issue ID")
        data = await self._execute(_ISSUE_QUERY, {"id": checked_issue_id})
        return _parse_issue(_require_mapping(data.get("issue"), name="issue"))

    async def labels(
        self,
        *,
        team_id: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> Connection[Label]:
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        if team_id is None:
            label_filter = None
        else:
            checked_team_id = _validate_identifier(team_id, name="team ID")
            # Workspace-wide labels (team: null) also apply to the selected team.
            label_filter = {
                "or": [
                    {"team": {"id": {"eq": checked_team_id}}},
                    {"team": {"null": True}},
                ]
            }
        data = await self._execute(
            _LABELS_QUERY,
            {"first": page_size, "after": cursor, "filter": label_filter},
        )
        return _parse_connection(data, "issueLabels", _parse_label)

    async def projects(
        self,
        *,
        team_id: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> Connection[Project]:
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        if team_id is None:
            project_filter = None
        else:
            checked_team_id = _validate_identifier(team_id, name="team ID")
            project_filter = {"accessibleTeams": {"id": {"eq": checked_team_id}}}
        data = await self._execute(
            _PROJECTS_QUERY,
            {"first": page_size, "after": cursor, "filter": project_filter},
        )
        return _parse_connection(data, "projects", _parse_project)

    async def users(
        self,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> Connection[User]:
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        data = await self._execute(
            _USERS_QUERY,
            {"first": page_size, "after": cursor},
        )
        return _parse_connection(data, "users", _parse_user)

    async def team_states(
        self,
        team_id: str,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> Connection[WorkflowState]:
        checked_team_id = _validate_identifier(team_id, name="team ID")
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        data = await self._execute(
            _TEAM_STATES_QUERY,
            {"first": page_size, "after": cursor, "teamId": checked_team_id},
        )
        return _parse_connection(data, "workflowStates", _parse_state)

    async def comments(
        self,
        issue_id: str,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        after: str | None = None,
    ) -> Connection[Comment]:
        checked_issue_id = _validate_identifier(issue_id, name="issue ID")
        _validate_page_size(page_size)
        cursor = _validate_cursor(after)
        issue_filter = {"issue": {"id": {"eq": checked_issue_id}}}
        data = await self._execute(
            _COMMENTS_QUERY,
            {"first": page_size, "after": cursor, "filter": issue_filter},
        )
        return _parse_connection(data, "comments", _parse_comment)

    async def iter_teams(
        self,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        max_pages: int = MAX_ITERATOR_PAGES,
    ) -> AsyncIterator[Team]:
        _validate_max_pages(max_pages)
        cursor: str | None = None
        seen: set[str] = set()
        for _ in range(max_pages):
            page = await self.teams(page_size=page_size, after=cursor)
            for team in page.teams:
                yield team
            if not page.has_next_page:
                return
            if page.end_cursor is None or page.end_cursor in seen:
                raise LinearPaginationError("Linear pagination did not advance.")
            seen.add(page.end_cursor)
            cursor = page.end_cursor
        raise LinearPaginationError("Linear pagination safety limit reached.")

    async def iter_issues(
        self,
        *,
        team_id: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        max_pages: int = MAX_ITERATOR_PAGES,
    ) -> AsyncIterator[Issue]:
        _validate_max_pages(max_pages)
        cursor: str | None = None
        seen: set[str] = set()
        for _ in range(max_pages):
            page = await self.issues(
                team_id=team_id,
                page_size=page_size,
                after=cursor,
            )
            for issue in page.issues:
                yield issue
            if not page.has_next_page:
                return
            if page.end_cursor is None or page.end_cursor in seen:
                raise LinearPaginationError("Linear pagination did not advance.")
            seen.add(page.end_cursor)
            cursor = page.end_cursor
        raise LinearPaginationError("Linear pagination safety limit reached.")


_ISSUE_CREATE_MUTATION = f"""
mutation ShixuIssueCreate($input: IssueCreateInput!) {{
  issueCreate(input: $input) {{
    success
    issue {{ {_ISSUE_FIELDS} }}
  }}
}}
"""

_ISSUE_UPDATE_MUTATION = f"""
mutation ShixuIssueUpdate($id: String!, $input: IssueUpdateInput!) {{
  issueUpdate(id: $id, input: $input) {{
    success
    issue {{ {_ISSUE_FIELDS} }}
  }}
}}
"""

_ISSUE_DELETE_MUTATION = """
mutation ShixuIssueDelete($id: String!) {
  issueDelete(id: $id) { success }
}
"""

_ISSUE_RELATION_CREATE_MUTATION = """
mutation ShixuIssueRelationCreate($input: IssueRelationCreateInput!) {
  issueRelationCreate(input: $input) {
    success
    issueRelation { id type }
  }
}
"""

_ISSUE_RELATION_DELETE_MUTATION = """
mutation ShixuIssueRelationDelete($id: String!) {
  issueRelationDelete(id: $id) { success }
}
"""

_PROJECT_CREATE_MUTATION = """
mutation ShixuProjectCreate($input: ProjectCreateInput!) {
  projectCreate(input: $input) {
    success
    project { id name color }
  }
}
"""

_ISSUE_LABEL_FIELDS = """
      id
      name
      color
      team { id }
      isGroup
      parent { id }
      archivedAt
      groupType
"""

_ISSUE_LABEL_CREATE_MUTATION = f"""
mutation ShixuIssueLabelCreate($input: IssueLabelCreateInput!) {{
  issueLabelCreate(input: $input) {{
    success
    issueLabel {{ {_ISSUE_LABEL_FIELDS} }}
  }}
}}
"""

_ISSUE_LABEL_UPDATE_MUTATION = f"""
mutation ShixuIssueLabelUpdate($id: String!, $input: IssueLabelUpdateInput!) {{
  issueLabelUpdate(id: $id, input: $input) {{
    success
    issueLabel {{ {_ISSUE_LABEL_FIELDS} }}
  }}
}}
"""

_ISSUE_LABEL_RETIRE_MUTATION = f"""
mutation ShixuIssueLabelRetire($id: String!) {{
  issueLabelRetire(id: $id) {{
    success
    issueLabel {{ {_ISSUE_LABEL_FIELDS} }}
  }}
}}
"""

_COMMENT_CREATE_MUTATION = """
mutation ShixuCommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) {
    success
    comment {
      id
      body
      issueId
      createdAt
      updatedAt
      user { id name }
    }
  }
}
"""

# Explicit allow-list of write documents. No caller-supplied GraphQL reaches
# the network; each mutation is wrapped by a typed method below.
_WRITE_MUTATIONS = frozenset(
    {
        _ISSUE_CREATE_MUTATION,
        _ISSUE_UPDATE_MUTATION,
        _ISSUE_DELETE_MUTATION,
        _ISSUE_RELATION_CREATE_MUTATION,
        _ISSUE_RELATION_DELETE_MUTATION,
        _ISSUE_LABEL_CREATE_MUTATION,
        _ISSUE_LABEL_UPDATE_MUTATION,
        _ISSUE_LABEL_RETIRE_MUTATION,
        _PROJECT_CREATE_MUTATION,
        _COMMENT_CREATE_MUTATION,
    }
)

_UNSET = object()


def _validate_label_name(value: Any) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value.strip()) <= 100
        or any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value)
    ):
        raise LinearInputError("Invalid Linear label name.")
    return value.strip()


def _parse_label_payload(data: Mapping[str, Any], key: str) -> Label:
    payload = _require_mapping(data.get(key), name="issue label payload")
    success = payload.get("success")
    if type(success) is not bool or not success:
        raise LinearResponseError("Linear API request was not successful.")
    return _parse_label(payload.get("issueLabel"))


_PROJECT_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def _validate_project_name(value: Any) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value.strip()) <= MAX_TITLE_LENGTH
        or any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value)
    ):
        raise LinearInputError("Invalid Linear project name.")
    return value.strip()


def _validate_project_color(value: Any) -> str:
    if not isinstance(value, str) or not _PROJECT_COLOR.fullmatch(value):
        raise LinearInputError("Invalid Linear project color.")
    return value


def _parse_project_payload(data: Mapping[str, Any], key: str) -> Project:
    payload = _require_mapping(data.get(key), name="project payload")
    success = payload.get("success")
    if type(success) is not bool or not success:
        raise LinearResponseError("Linear API request was not successful.")
    return _parse_project(payload.get("project"))


def _validate_title(value: Any) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value) <= MAX_TITLE_LENGTH
        or not value.strip()
        or any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value)
    ):
        raise LinearInputError("Invalid Linear issue title.")
    return value


def _validate_text(value: Any, *, name: str, allow_empty: bool) -> str:
    if not isinstance(value, str) or len(value) > MAX_TEXT_LENGTH:
        raise LinearInputError(f"Invalid Linear {name}.")
    if not allow_empty and not value.strip():
        raise LinearInputError(f"Invalid Linear {name}.")
    if "\x00" in value:
        raise LinearInputError(f"Invalid Linear {name}.")
    return value


def _validate_priority(value: Any) -> int:
    if type(value) is not int or not 0 <= value <= 4:
        raise LinearInputError("Invalid Linear priority.")
    return value


def _validate_due_date(value: Any) -> str:
    if not isinstance(value, str) or not _DUE_DATE.fullmatch(value):
        raise LinearInputError("Invalid Linear due date.")
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise LinearInputError("Invalid Linear due date.") from None
    return value


def _validate_label_ids(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > MAX_LABEL_IDS:
        raise LinearInputError("Invalid Linear label IDs.")
    label_ids = [_validate_identifier(label_id, name="label ID") for label_id in value]
    if len(set(label_ids)) != len(label_ids):
        raise LinearInputError("Invalid Linear label IDs.")
    return label_ids


def _validate_optional_identifier(value: Any, *, name: str) -> str | None:
    if value is None:
        return None
    return _validate_identifier(value, name=name)


def _validate_uuid_v4(value: Any) -> str:
    if not isinstance(value, str):
        raise LinearInputError("Invalid Linear comment ID.")
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        raise LinearInputError("Invalid Linear comment ID.") from None
    if parsed.version != 4:
        raise LinearInputError("Invalid Linear comment ID.")
    return str(parsed)


def _parse_issue_payload(data: Mapping[str, Any], key: str) -> Issue:
    payload = _require_mapping(data.get(key), name=f"{key} payload")
    success = payload.get("success")
    if type(success) is not bool or not success:
        raise LinearResponseError("Linear API request was not successful.")
    return _parse_issue(payload.get("issue"))


class LinearWriteClient(LinearReadOnlyClient):
    """Fixed read and write operations for one authorized Linear workspace.

    Callers never supply GraphQL documents or arbitrary field maps. Mutations
    are limited to the checked-in documents in ``_WRITE_MUTATIONS`` and are
    exposed through the typed methods below. Mutation responses do not carry
    the organization field; authorization is bounded by the server-held token
    and the configured workspace used by all read operations.
    """

    async def _mutate(
        self, mutation: str, variables: dict[str, Any]
    ) -> Mapping[str, Any]:
        if mutation not in _WRITE_MUTATIONS:
            raise LinearConfigurationError("Linear adapter configuration is invalid.")
        return await self._post(mutation, variables)

    async def create_issue(
        self,
        *,
        title: str,
        team_id: str,
        description: str | None = None,
        state_id: str | None = None,
        assignee_id: str | None = None,
        delegate_id: str | None = None,
        priority: int | None = None,
        parent_id: str | None = None,
        project_id: str | None = None,
        label_ids: list[str] | None = None,
        due_date: str | None = None,
    ) -> Issue:
        mutation_input: dict[str, Any] = {
            "title": _validate_title(title),
            "teamId": _validate_identifier(team_id, name="team ID"),
        }
        if description is not None:
            mutation_input["description"] = _validate_text(
                description, name="issue description", allow_empty=True
            )
        if state_id is not None:
            mutation_input["stateId"] = _validate_identifier(state_id, name="state ID")
        if assignee_id is not None:
            mutation_input["assigneeId"] = _validate_identifier(
                assignee_id, name="assignee ID"
            )
        if delegate_id is not None:
            mutation_input["delegateId"] = _validate_identifier(
                delegate_id, name="delegate ID"
            )
        if priority is not None:
            mutation_input["priority"] = _validate_priority(priority)
        if parent_id is not None:
            mutation_input["parentId"] = _validate_identifier(
                parent_id, name="parent issue ID"
            )
        if project_id is not None:
            mutation_input["projectId"] = _validate_identifier(
                project_id, name="project ID"
            )
        if label_ids is not None:
            mutation_input["labelIds"] = _validate_label_ids(label_ids)
        if due_date is not None:
            mutation_input["dueDate"] = _validate_due_date(due_date)

        data = await self._mutate(_ISSUE_CREATE_MUTATION, {"input": mutation_input})
        return _parse_issue_payload(data, "issueCreate")

    async def update_issue(
        self,
        issue_id: str,
        *,
        title: str | object = _UNSET,
        description: str | None | object = _UNSET,
        state_id: str | None | object = _UNSET,
        assignee_id: str | None | object = _UNSET,
        delegate_id: str | None | object = _UNSET,
        parent_id: str | None | object = _UNSET,
        project_id: str | None | object = _UNSET,
        priority: int | None | object = _UNSET,
        label_ids: list[str] | None | object = _UNSET,
        due_date: str | None | object = _UNSET,
        sort_order: float | None | object = _UNSET,
    ) -> Issue:
        checked_issue_id = _validate_identifier(issue_id, name="issue ID")
        changes: dict[str, Any] = {}
        if title is not _UNSET:
            changes["title"] = _validate_title(title)
        if description is not _UNSET:
            # Linear ignores null for description; an empty string clears it.
            changes["description"] = (
                ""
                if description is None
                else _validate_text(
                    description, name="issue description", allow_empty=True
                )
            )
        if state_id is not _UNSET:
            if state_id is None:
                raise LinearInputError("Linear issue state cannot be cleared.")
            changes["stateId"] = _validate_identifier(state_id, name="state ID")
        if assignee_id is not _UNSET:
            changes["assigneeId"] = _validate_optional_identifier(
                assignee_id, name="assignee ID"
            )
        if delegate_id is not _UNSET:
            changes["delegateId"] = _validate_optional_identifier(
                delegate_id, name="delegate ID"
            )
        if parent_id is not _UNSET:
            changes["parentId"] = _validate_optional_identifier(
                parent_id, name="parent issue ID"
            )
        if project_id is not _UNSET:
            # Linear accepts null to remove an issue from its project.
            changes["projectId"] = _validate_optional_identifier(
                project_id, name="project ID"
            )
        if priority is not _UNSET:
            # Linear priority 0 means "no priority"; null is rejected upstream.
            changes["priority"] = (
                0 if priority is None else _validate_priority(priority)
            )
        if label_ids is not _UNSET:
            changes["labelIds"] = (
                [] if label_ids is None else _validate_label_ids(label_ids)
            )
        if due_date is not _UNSET:
            changes["dueDate"] = (
                None if due_date is None else _validate_due_date(due_date)
            )
        if sort_order is not _UNSET:
            if sort_order is None:
                raise LinearInputError("Linear issue sort order cannot be cleared.")
            if (
                not isinstance(sort_order, (int, float))
                or isinstance(sort_order, bool)
                or sort_order != sort_order
            ):
                raise LinearInputError("Invalid Linear sort order.")
            if abs(sort_order) > 1_000_000_000_000:
                raise LinearInputError("Invalid Linear sort order.")
            changes["sortOrder"] = float(sort_order)
        if not changes:
            raise LinearInputError("No Linear issue fields were provided.")

        data = await self._mutate(
            _ISSUE_UPDATE_MUTATION, {"id": checked_issue_id, "input": changes}
        )
        return _parse_issue_payload(data, "issueUpdate")

    async def set_blocked_by(self, issue_id: str, blocked_by_ids: list[str]) -> Issue:
        checked_issue_id = _validate_identifier(issue_id, name="issue ID")
        blockers = _validate_label_ids(blocked_by_ids)
        if checked_issue_id in blockers:
            raise LinearInputError("An issue cannot block itself.")

        data = await self._execute(_ISSUE_RELATIONS_QUERY, {"id": checked_issue_id})
        issue_node = _require_mapping(data.get("issue"), name="issue")
        inverses = _require_mapping(
            issue_node.get("inverseRelations"), name="inverse relations"
        )
        relation_nodes = inverses.get("nodes")
        if not isinstance(relation_nodes, list):
            raise LinearResponseError("Linear API returned an invalid response.")

        current: dict[str, str] = {}
        for relation in relation_nodes:
            mapping = _require_mapping(relation, name="issue relation")
            if _require_str(mapping, "type") != "blocks":
                continue
            blocker_id = _optional_nested_id(mapping, "issue")
            if blocker_id is not None:
                current[_require_str(mapping, "id")] = blocker_id

        wanted = set(blockers)
        existing_blockers = set(current.values())
        for relation_id, blocker_id in current.items():
            if blocker_id not in wanted:
                await self._mutate(_ISSUE_RELATION_DELETE_MUTATION, {"id": relation_id})
        for blocker_id in blockers:
            if blocker_id in existing_blockers:
                continue
            await self._mutate(
                _ISSUE_RELATION_CREATE_MUTATION,
                {
                    "input": {
                        "type": "blocks",
                        "issueId": blocker_id,
                        "relatedIssueId": checked_issue_id,
                    }
                },
            )
        return await self.issue(checked_issue_id)

    async def create_project(
        self,
        *,
        name: str,
        team_id: str,
        description: str | None = None,
        color: str | None = None,
    ) -> Project:
        project_input: dict[str, Any] = {
            "name": _validate_project_name(name),
            "teamIds": [_validate_identifier(team_id, name="team ID")],
        }
        if description is not None:
            project_input["description"] = _validate_text(
                description, name="project description", allow_empty=True
            )
        if color is not None:
            project_input["color"] = _validate_project_color(color)
        data = await self._mutate(_PROJECT_CREATE_MUTATION, {"input": project_input})
        return _parse_project_payload(data, "projectCreate")

    async def create_label(
        self,
        name: str,
        *,
        team_id: str | None = None,
        parent_id: str | None = None,
        is_group: bool = False,
        group_type: str | None = None,
    ) -> Label:
        checked_name = _validate_label_name(name)
        if type(is_group) is not bool:
            raise LinearInputError("Invalid Linear label group.")
        if is_group and parent_id is not None:
            raise LinearInputError("Linear label groups cannot be nested.")
        if group_type is not None:
            if not is_group or group_type not in ("singleSelect", "multiSelect"):
                raise LinearInputError("Invalid Linear label group type.")
        label_input: dict[str, Any] = {"name": checked_name}
        if team_id is not None:
            label_input["teamId"] = _validate_identifier(team_id, name="team ID")
        if parent_id is not None:
            label_input["parentId"] = _validate_identifier(
                parent_id, name="label group ID"
            )
        if is_group:
            label_input["isGroup"] = True
        if group_type is not None:
            label_input["groupType"] = group_type
        data = await self._mutate(_ISSUE_LABEL_CREATE_MUTATION, {"input": label_input})
        return _parse_label_payload(data, "issueLabelCreate")

    async def update_label(
        self,
        label_id: str,
        *,
        name: str | object = _UNSET,
        parent_id: str | None | object = _UNSET,
    ) -> Label:
        checked_label_id = _validate_identifier(label_id, name="label ID")
        changes: dict[str, Any] = {}
        if name is not _UNSET:
            changes["name"] = _validate_label_name(name)
        if parent_id is not _UNSET:
            # Linear accepts null to remove a label from its group.
            changes["parentId"] = (
                None
                if parent_id is None
                else _validate_identifier(parent_id, name="label group ID")
            )
        if not changes:
            raise LinearInputError("No Linear label fields were provided.")
        data = await self._mutate(
            _ISSUE_LABEL_UPDATE_MUTATION,
            {"id": checked_label_id, "input": changes},
        )
        return _parse_label_payload(data, "issueLabelUpdate")

    async def archive_label(self, label_id: str) -> Label:
        checked_label_id = _validate_identifier(label_id, name="label ID")
        data = await self._mutate(
            _ISSUE_LABEL_RETIRE_MUTATION, {"id": checked_label_id}
        )
        return _parse_label_payload(data, "issueLabelRetire")

    async def delete_issue(self, issue_id: str) -> bool:
        checked_issue_id = _validate_identifier(issue_id, name="issue ID")
        data = await self._mutate(_ISSUE_DELETE_MUTATION, {"id": checked_issue_id})
        payload = _require_mapping(data.get("issueDelete"), name="issue delete payload")
        success = payload.get("success")
        if type(success) is not bool or not success:
            raise LinearResponseError("Linear API request was not successful.")
        return True

    async def create_comment(
        self,
        issue_id: str,
        *,
        body: str,
        id: str | None = None,
    ) -> Comment:
        mutation_input: dict[str, Any] = {
            "issueId": _validate_identifier(issue_id, name="issue ID"),
            "body": _validate_text(body, name="comment body", allow_empty=False),
        }
        if id is not None:
            mutation_input["id"] = _validate_uuid_v4(id)

        data = await self._mutate(_COMMENT_CREATE_MUTATION, {"input": mutation_input})
        payload = _require_mapping(
            data.get("commentCreate"), name="comment create payload"
        )
        success = payload.get("success")
        if type(success) is not bool or not success:
            raise LinearResponseError("Linear API request was not successful.")
        return _parse_comment(payload.get("comment"))
