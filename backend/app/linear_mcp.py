"""One authenticated Linear Streamable HTTP connection per Agent run."""

import httpx2
from mcp.client import Client

from app.linear_session import LinearSession

ENDPOINT = "https://mcp.linear.app/mcp"

READ = frozenset(
    {
        "ListTeams",
        "ListUsers",
        "ListTeamMembers",
        "ListIssues",
        "ListIssueLabels",
        "ListProjects",
        "ListCycles",
        "list_teams",
        "get_team",
        "list_users",
        "get_user",
        "list_issues",
        "get_issue",
        "list_issue_statuses",
        "get_issue_status",
        "list_issue_labels",
        "list_projects",
        "get_project",
        "list_comments",
        "list_cycles",
    }
)
# Linear marks even CreateIssue destructive. Permit only named mutations.
WRITE = frozenset(
    {
        "CreateIssue",
        "UpdateIssue",
        "CreateProject",
        "PostComment",
        "CreateIssueLabel",
        "UpdateIssueLabel",
        "save_issue",
        "create_issue",
        "update_issue",
        "save_project",
        "create_project",
        "create_issue_label",
        "create_comment",
        "save_comment",
    }
)


class _SessionAuth(httpx2.Auth):
    def __init__(self, session: LinearSession):
        self._key = session.api_key

    def auth_flow(self, request):
        if request.url != httpx2.URL(ENDPOINT) or not self._key:
            raise ValueError("Invalid Linear MCP request")
        request.headers["Authorization"] = f"Bearer {self._key}"
        yield request


def connect(session: LinearSession, timeout: float) -> Client:
    # MCP SDK's legacy negotiation sends initialize over Streamable HTTP.
    return Client(
        ENDPOINT,
        auth=_SessionAuth(session),
        mode="legacy",
        read_timeout_seconds=timeout,
    )


async def discover(client: Client):
    tools = {}
    cursor = None
    seen = set()
    while True:
        page = await client.list_tools(cursor=cursor)
        for tool in page.tools:
            if tool.name in WRITE or (
                tool.name in READ
                and not (tool.annotations and tool.annotations.destructive_hint is True)
            ):
                tools[tool.name] = tool
        cursor = page.next_cursor
        if not cursor:
            break
        if cursor in seen:
            raise ValueError("Repeated Linear MCP cursor")
        seen.add(cursor)
    if not tools:
        raise ValueError("No supported Linear MCP tools")
    return tools.values()
