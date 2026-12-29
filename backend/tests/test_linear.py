import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from unittest import IsolatedAsyncioTestCase

import httpx

from app.linear import (
    LINEAR_GRAPHQL_ENDPOINT,
    Connection,
    Issue,
    IssuePage,
    Label,
    LinearConfigurationError,
    LinearGraphQLError,
    LinearHTTPError,
    LinearInputError,
    LinearPaginationError,
    LinearReadOnlyClient,
    LinearResponseError,
    LinearTransportError,
    LinearWorkspaceMismatchError,
    Project,
    Team,
    TeamPage,
    Viewer,
)

Handler = Callable[[httpx.Request], Awaitable[httpx.Response]]


@asynccontextmanager
async def adapter_for(
    handler: Handler,
    *,
    workspace_id: str = "workspace-1",
    access_token: str = "test-token",
    follow_redirects: bool = False,
) -> AsyncIterator[LinearReadOnlyClient]:
    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(
        transport=transport,
        follow_redirects=follow_redirects,
    ) as client:
        yield LinearReadOnlyClient(
            client,
            access_token=access_token,
            workspace_id=workspace_id,
        )


def data_response(data: dict[str, Any]) -> httpx.Response:
    return httpx.Response(
        200,
        json={"data": {"organization": {"id": "workspace-1"}, **data}},
    )


def request_body(request: httpx.Request) -> dict[str, Any]:
    return json.loads(request.content)


class LinearReadOnlyClientTest(IsolatedAsyncioTestCase):
    async def test_current_user_uses_fixed_official_endpoint(self) -> None:
        requests: list[httpx.Request] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return data_response(
                {"viewer": {"id": "user-1", "name": "Ada", "email": "ada@example.test"}}
            )

        async with adapter_for(handler) as adapter:
            viewer = await adapter.current_user()

        self.assertEqual(
            viewer,
            Viewer(
                id="user-1",
                name="Ada",
                email="ada@example.test",
                workspace_id="workspace-1",
            ),
        )
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(str(request.url), LINEAR_GRAPHQL_ENDPOINT)
        self.assertEqual(request.headers["authorization"], "Bearer test-token")
        self.assertEqual(request.headers["accept"], "application/json")
        body = request_body(request)
        self.assertEqual(body["variables"], {})
        self.assertTrue(body["query"].lstrip().startswith("query ShixuViewer"))

    async def test_workspace_mismatch_rejects_and_sanitizes_data(self) -> None:
        secret = "SECRET-VIEWER-DATA"

        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "organization": {"id": "other-workspace"},
                        "viewer": {
                            "id": "user-other",
                            "name": secret,
                            "email": f"{secret}@example.test",
                        },
                    }
                },
            )

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearWorkspaceMismatchError) as caught:
                await adapter.current_user()

        message = str(caught.exception)
        self.assertNotIn(secret, message)
        self.assertNotIn("other-workspace", message)
        self.assertNotIn("test-token", message)
        self.assertIsNone(caught.exception.__cause__)

    async def test_every_operation_checks_the_workspace(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "organization": {"id": "other-workspace"},
                        "teams": {"nodes": [], "pageInfo": {"hasNextPage": False}},
                        "issues": {"nodes": [], "pageInfo": {"hasNextPage": False}},
                    }
                },
            )

        calls = [
            ("teams", lambda adapter: adapter.teams()),
            ("issues", lambda adapter: adapter.issues()),
            ("labels", lambda adapter: adapter.labels(team_id="team-1")),
            ("projects", lambda adapter: adapter.projects(team_id="team-1")),
            ("team_states", lambda adapter: adapter.team_states("team-1")),
        ]
        async with adapter_for(handler) as adapter:
            for name, call in calls:
                with self.subTest(operation=name):
                    with self.assertRaises(LinearWorkspaceMismatchError):
                        await call(adapter)

    async def test_teams_page_uses_cursor_and_parses_nodes(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            variables.append(body["variables"])
            return data_response(
                {
                    "teams": {
                        "nodes": [
                            {"id": "team-1", "key": "ENG", "name": "Engineering"},
                            {"id": "team-2", "key": "OPS", "name": "Operations"},
                        ],
                        "pageInfo": {"hasNextPage": True, "endCursor": "cursor-1"},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.teams(page_size=2, after="cursor-0")

        self.assertEqual(
            page,
            TeamPage(
                teams=(
                    Team(id="team-1", key="ENG", name="Engineering"),
                    Team(id="team-2", key="OPS", name="Operations"),
                ),
                has_next_page=True,
                end_cursor="cursor-1",
            ),
        )
        self.assertEqual(variables, [{"first": 2, "after": "cursor-0"}])

    async def test_iter_teams_follows_pagination_until_done(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            variables.append(body["variables"])
            after = body["variables"]["after"]
            if after is None:
                return data_response(
                    {
                        "teams": {
                            "nodes": [
                                {"id": "team-1", "key": "ENG", "name": "Engineering"}
                            ],
                            "pageInfo": {"hasNextPage": True, "endCursor": "cursor-1"},
                        }
                    }
                )
            self.assertEqual(after, "cursor-1")
            return data_response(
                {
                    "teams": {
                        "nodes": [{"id": "team-2", "key": "OPS", "name": "Operations"}],
                        "pageInfo": {"hasNextPage": False, "endCursor": "cursor-2"},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            teams = [team async for team in adapter.iter_teams(page_size=1)]

        self.assertEqual([team.id for team in teams], ["team-1", "team-2"])
        self.assertEqual(
            variables,
            [
                {"first": 1, "after": None},
                {"first": 1, "after": "cursor-1"},
            ],
        )

    async def test_issues_page_filters_by_team_and_parses_fields(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            variables.append(body["variables"])
            return data_response(
                {
                    "issues": {
                        "nodes": [
                            {
                                "id": "issue-1",
                                "identifier": "ENG-1",
                                "title": "First issue",
                                "priority": 2,
                                "updatedAt": "2026-12-18T00:00:00.000Z",
                                "state": {
                                    "id": "state-1",
                                    "name": "In Progress",
                                    "type": "started",
                                },
                                "team": {"id": "team-1"},
                                "assignee": {"id": "user-1"},
                                "delegate": {"id": "agent-1"},
                                "parent": {"id": "issue-0"},
                            },
                            {
                                "id": "issue-2",
                                "identifier": "ENG-2",
                                "title": "Second issue",
                                "priority": None,
                                "updatedAt": None,
                                "state": None,
                                "team": None,
                                "assignee": None,
                                "delegate": None,
                                "parent": None,
                            },
                        ],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.issues(team_id="team-1", page_size=25)

        self.assertEqual(
            page,
            IssuePage(
                issues=(
                    Issue(
                        id="issue-1",
                        identifier="ENG-1",
                        title="First issue",
                        state_id="state-1",
                        state_name="In Progress",
                        state_type="started",
                        team_id="team-1",
                        assignee_id="user-1",
                        delegate_id="agent-1",
                        parent_id="issue-0",
                        priority=2,
                        updated_at="2026-12-18T00:00:00.000Z",
                    ),
                    Issue(
                        id="issue-2",
                        identifier="ENG-2",
                        title="Second issue",
                        state_id=None,
                        state_name=None,
                        state_type=None,
                        team_id=None,
                        assignee_id=None,
                        delegate_id=None,
                        parent_id=None,
                        priority=None,
                        updated_at=None,
                    ),
                ),
                has_next_page=False,
                end_cursor=None,
            ),
        )
        self.assertEqual(
            variables,
            [
                {
                    "first": 25,
                    "after": None,
                    "filter": {"team": {"id": {"eq": "team-1"}}},
                }
            ],
        )

    async def test_issues_without_team_filter_sends_null_filter(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            variables.append(body["variables"])
            return data_response(
                {
                    "issues": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.issues()

        self.assertEqual(
            page, IssuePage(issues=(), has_next_page=False, end_cursor=None)
        )
        self.assertEqual(
            variables,
            [{"first": 50, "after": None, "filter": None}],
        )

    async def test_iter_issues_paginates_with_team_filter(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            variables.append(body["variables"])
            after = body["variables"]["after"]
            if after is None:
                return data_response(
                    {
                        "issues": {
                            "nodes": [
                                {
                                    "id": "issue-1",
                                    "identifier": "ENG-1",
                                    "title": "First issue",
                                    "priority": 1,
                                    "updatedAt": None,
                                    "state": None,
                                    "team": {"id": "team-1"},
                                    "assignee": None,
                                    "delegate": None,
                                    "parent": None,
                                }
                            ],
                            "pageInfo": {"hasNextPage": True, "endCursor": "cursor-1"},
                        }
                    }
                )
            self.assertEqual(after, "cursor-1")
            return data_response(
                {
                    "issues": {
                        "nodes": [
                            {
                                "id": "issue-2",
                                "identifier": "ENG-2",
                                "title": "Second issue",
                                "priority": 0,
                                "updatedAt": None,
                                "state": None,
                                "team": {"id": "team-1"},
                                "assignee": None,
                                "delegate": None,
                                "parent": None,
                            }
                        ],
                        "pageInfo": {"hasNextPage": False, "endCursor": "cursor-2"},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            issues = [
                issue
                async for issue in adapter.iter_issues(team_id="team-1", page_size=1)
            ]

        self.assertEqual([issue.id for issue in issues], ["issue-1", "issue-2"])
        self.assertEqual(
            variables,
            [
                {
                    "first": 1,
                    "after": None,
                    "filter": {"team": {"id": {"eq": "team-1"}}},
                },
                {
                    "first": 1,
                    "after": "cursor-1",
                    "filter": {"team": {"id": {"eq": "team-1"}}},
                },
            ],
        )

    async def test_only_fixed_read_only_queries_are_sent(self) -> None:
        queries: list[str] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            query = body["query"]
            queries.append(query)
            if "ShixuViewer" in query:
                return data_response(
                    {"viewer": {"id": "user-1", "name": "Ada", "email": None}}
                )
            if "ShixuTeams" in query:
                return data_response(
                    {
                        "teams": {
                            "nodes": [],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                        }
                    }
                )
            if "ShixuIssues" in query:
                return data_response(
                    {
                        "issues": {
                            "nodes": [],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                        }
                    }
                )
            raise AssertionError("unexpected GraphQL document")

        async with adapter_for(handler) as adapter:
            await adapter.current_user()
            await adapter.teams()
            await adapter.issues()

        self.assertEqual(len(queries), 3)
        for query in queries:
            self.assertTrue(query.lstrip().startswith("query "))
            self.assertNotIn("mutation", query)

    async def test_graphql_errors_are_sanitized(self) -> None:
        secret = "SECRET-GRAPHQL-MESSAGE"

        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "errors": [
                        {
                            "message": secret,
                            "extensions": {"token": "test-token", "detail": secret},
                        }
                    ],
                    "data": {
                        "organization": {"id": "workspace-1"},
                        "viewer": {"id": secret},
                    },
                },
            )

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearGraphQLError) as caught:
                await adapter.current_user()

        message = str(caught.exception)
        self.assertNotIn(secret, message)
        self.assertNotIn("test-token", message)
        self.assertIsNone(caught.exception.__cause__)

    async def test_http_errors_are_sanitized(self) -> None:
        secret = "SECRET-UPSTREAM-BODY"

        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(429, content=secret.encode())

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearHTTPError) as caught:
                await adapter.current_user()

        self.assertEqual(caught.exception.status_code, 429)
        message = str(caught.exception)
        self.assertNotIn(secret, message)
        self.assertNotIn("test-token", message)

    async def test_transport_errors_are_sanitized(self) -> None:
        secret = "SECRET-TRANSPORT-DETAIL"

        async def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError(secret)

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearTransportError) as caught:
                await adapter.current_user()

        message = str(caught.exception)
        self.assertNotIn(secret, message)
        self.assertNotIn("test-token", message)
        self.assertIsNone(caught.exception.__cause__)

    async def test_malformed_json_is_sanitized(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                content=b"not-json-SECRET",
                headers={"content-type": "application/json"},
            )

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearResponseError) as caught:
                await adapter.current_user()

        self.assertNotIn("SECRET", str(caught.exception))

    async def test_redirects_are_not_followed_even_if_client_allows_them(self) -> None:
        requests: list[httpx.Request] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                307,
                headers={"Location": "https://example.test/graphql"},
            )

        async with adapter_for(handler, follow_redirects=True) as adapter:
            with self.assertRaises(LinearHTTPError) as caught:
                await adapter.current_user()

        self.assertEqual(caught.exception.status_code, 307)
        self.assertEqual(len(requests), 1)
        self.assertEqual(str(requests[0].url), LINEAR_GRAPHQL_ENDPOINT)

    async def test_incomplete_or_malformed_responses_are_rejected(self) -> None:
        response_cases: list[tuple[str, Any]] = [
            ("missing organization", {"viewer": {"id": "user-1"}}),
            ("organization wrong shape", {"organization": "workspace-1"}),
            (
                "missing viewer",
                {"organization": {"id": "workspace-1"}},
            ),
            (
                "viewer wrong shape",
                {"organization": {"id": "workspace-1"}, "viewer": []},
            ),
            (
                "teams missing nodes list",
                {
                    "organization": {"id": "workspace-1"},
                    "teams": {"nodes": {}, "pageInfo": {"hasNextPage": False}},
                },
            ),
            (
                "pageInfo missing",
                {
                    "organization": {"id": "workspace-1"},
                    "teams": {"nodes": []},
                },
            ),
            (
                "hasNextPage not bool",
                {
                    "organization": {"id": "workspace-1"},
                    "teams": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": "yes", "endCursor": None},
                    },
                },
            ),
            (
                "hasNextPage without endCursor",
                {
                    "organization": {"id": "workspace-1"},
                    "teams": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": True, "endCursor": None},
                    },
                },
            ),
            (
                "issues missing nodes list",
                {
                    "organization": {"id": "workspace-1"},
                    "issues": {"nodes": "bad", "pageInfo": {"hasNextPage": False}},
                },
            ),
        ]

        async def run_case(payload: dict[str, Any], operation: str) -> None:
            async def handler(request: httpx.Request) -> httpx.Response:
                return httpx.Response(200, json={"data": payload})

            async with adapter_for(handler) as adapter:
                if operation == "viewer":
                    await adapter.current_user()
                elif operation == "teams":
                    await adapter.teams()
                else:
                    await adapter.issues()

        for name, payload in response_cases:
            with self.subTest(case=name):
                operation = (
                    "teams"
                    if "teams" in payload
                    else "issues"
                    if "issues" in payload
                    else "viewer"
                )
                with self.assertRaises(LinearResponseError):
                    await run_case(payload, operation)

        async def bad_priority_handler(request: httpx.Request) -> httpx.Response:
            return data_response(
                {
                    "issues": {
                        "nodes": [
                            {
                                "id": "issue-1",
                                "identifier": "ENG-1",
                                "title": "Bad priority",
                                "priority": "high",
                            }
                        ],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    }
                }
            )

        async with adapter_for(bad_priority_handler) as adapter:
            with self.assertRaises(LinearResponseError):
                await adapter.issues()

    async def test_iterator_rejects_repeated_cursor(self) -> None:
        requests = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            return data_response(
                {
                    "issues": {
                        "nodes": [
                            {
                                "id": f"issue-{requests}",
                                "identifier": f"ENG-{requests}",
                                "title": "Repeated cursor",
                                "priority": None,
                                "updatedAt": None,
                                "state": None,
                                "team": None,
                                "assignee": None,
                                "delegate": None,
                                "parent": None,
                            }
                        ],
                        "pageInfo": {
                            "hasNextPage": True,
                            "endCursor": "same-cursor",
                        },
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearPaginationError):
                async for _ in adapter.iter_issues():
                    pass

        self.assertEqual(requests, 2)

    async def test_iterator_has_a_page_safety_limit(self) -> None:
        requests = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            return data_response(
                {
                    "teams": {
                        "nodes": [],
                        "pageInfo": {
                            "hasNextPage": True,
                            "endCursor": f"cursor-{requests}",
                        },
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            with self.assertRaises(LinearPaginationError):
                async for _ in adapter.iter_teams(max_pages=1):
                    pass

        self.assertEqual(requests, 1)

    async def test_invalid_configuration_is_rejected_without_echoing_values(
        self,
    ) -> None:
        transport = httpx.MockTransport(lambda request: httpx.Response(500))
        async with httpx.AsyncClient(transport=transport) as client:
            for kwargs, secret in [
                (
                    {"access_token": "bad\ntoken", "workspace_id": "workspace-1"},
                    "bad\ntoken",
                ),
                (
                    {"access_token": "", "workspace_id": "workspace-1"},
                    "workspace-1",
                ),
                (
                    {"access_token": "test-token", "workspace_id": "bad workspace"},
                    "bad workspace",
                ),
                (
                    {"access_token": "test-token", "workspace_id": "bad/workspace"},
                    "bad/workspace",
                ),
            ]:
                with self.subTest(kwargs=kwargs):
                    with self.assertRaises(LinearConfigurationError) as caught:
                        LinearReadOnlyClient(client, **kwargs)
                    self.assertNotIn(secret, str(caught.exception))

            with self.assertRaises(TypeError):
                LinearReadOnlyClient(
                    client,
                    access_token="test-token",
                    workspace_id="workspace-1",
                    endpoint="https://example.test/graphql",
                )
            with self.assertRaises(TypeError):
                LinearReadOnlyClient(
                    client,
                    access_token="test-token",
                    workspace_id="workspace-1",
                    proxy="http://127.0.0.1:8080",
                )

    async def test_invalid_arguments_are_rejected_before_any_request(self) -> None:
        requests = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            return data_response(
                {
                    "teams": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    },
                    "issues": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    },
                }
            )

        async with adapter_for(handler) as adapter:
            for page_size in (0, 101, True, "10"):
                with self.subTest(page_size=page_size):
                    with self.assertRaises(LinearInputError):
                        await adapter.teams(page_size=page_size)  # type: ignore[arg-type]
                    with self.assertRaises(LinearInputError):
                        await adapter.issues(page_size=page_size)  # type: ignore[arg-type]

            for after in ("", " cursor", "cursor ", "x" * 513, "cur\nsor"):
                with self.subTest(after=after):
                    with self.assertRaises(LinearInputError):
                        await adapter.teams(after=after)
                    with self.assertRaises(LinearInputError):
                        await adapter.issues(after=after)

            for team_id in ("", " team-1", "team-1 ", "team\n1"):
                with self.subTest(team_id=team_id):
                    with self.assertRaises(LinearInputError):
                        await adapter.issues(team_id=team_id)

            for max_pages in (0, 1001, True):
                with self.subTest(max_pages=max_pages):
                    with self.assertRaises(LinearInputError):
                        async for _ in adapter.iter_teams(
                            max_pages=max_pages  # type: ignore[arg-type]
                        ):
                            pass

        self.assertEqual(requests, 0)


class LinearProjectsAndMetadataTest(IsolatedAsyncioTestCase):
    async def test_projects_page_filters_by_accessible_team(self) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            self.assertIn("ShixuProjects", body["query"])
            variables.append(body["variables"])
            return data_response(
                {
                    "projects": {
                        "nodes": [
                            {
                                "id": "project-1",
                                "name": "Project One",
                                "color": "#00ff00",
                            },
                            {
                                "id": "project-2",
                                "name": "Project Two",
                                "color": None,
                            },
                        ],
                        "pageInfo": {
                            "hasNextPage": True,
                            "endCursor": "cursor-1",
                        },
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.projects(
                team_id="team-1", page_size=2, after="cursor-0"
            )

        self.assertEqual(
            page,
            Connection(
                (
                    Project("project-1", "Project One", "#00ff00"),
                    Project("project-2", "Project Two", None),
                ),
                True,
                "cursor-1",
            ),
        )
        self.assertEqual(
            variables,
            [
                {
                    "first": 2,
                    "after": "cursor-0",
                    "filter": {"accessibleTeams": {"id": {"eq": "team-1"}}},
                }
            ],
        )

    async def test_projects_without_team_sends_null_filter(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            self.assertIsNone(body["variables"]["filter"])
            return data_response(
                {
                    "projects": {
                        "nodes": [],
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.projects()

        self.assertEqual(page, Connection((), False, None))

    async def test_team_scope_on_labels_includes_workspace_labels_and_preserves_team_id(
        self,
    ) -> None:
        variables: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            self.assertIn("ShixuLabels", body["query"])
            variables.append(body["variables"])
            return data_response(
                {
                    "issueLabels": {
                        "nodes": [
                            {
                                "id": "label-team",
                                "name": "Team Label",
                                "color": "#111111",
                                "team": {"id": "team-1"},
                            },
                            {
                                "id": "label-global",
                                "name": "Global Label",
                                "color": "#222222",
                                "team": None,
                            },
                        ],
                        "pageInfo": {
                            "hasNextPage": False,
                            "endCursor": None,
                        },
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.labels(team_id="team-1", page_size=10)

        self.assertEqual(
            page,
            Connection(
                (
                    Label("label-team", "Team Label", "#111111", "team-1"),
                    Label("label-global", "Global Label", "#222222", None),
                ),
                False,
                None,
            ),
        )
        self.assertEqual(
            variables,
            [
                {
                    "first": 10,
                    "after": None,
                    "filter": {
                        "or": [
                            {"team": {"id": {"eq": "team-1"}}},
                            {"team": {"null": True}},
                        ]
                    },
                }
            ],
        )

    async def test_states_return_every_workflow_state_with_color(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            self.assertIn("ShixuTeamStates", body["query"])
            self.assertEqual(
                body["variables"],
                {"first": 50, "after": None, "teamId": "team-1"},
            )
            return data_response(
                {
                    "workflowStates": {
                        "nodes": [
                            {
                                "id": "state-backlog",
                                "name": "Backlog",
                                "type": "backlog",
                                "color": "#aaaaaa",
                            },
                            {
                                "id": "state-todo",
                                "name": "Todo",
                                "type": "unstarted",
                                "color": "#bbbbbb",
                            },
                            {
                                "id": "state-start",
                                "name": "In Progress",
                                "type": "started",
                                "color": "#cccccc",
                            },
                            {
                                "id": "state-done",
                                "name": "Done",
                                "type": "completed",
                                "color": "#dddddd",
                            },
                            {
                                "id": "state-canceled",
                                "name": "Canceled",
                                "type": "canceled",
                                "color": "#eeeeee",
                            },
                            {
                                "id": "state-duplicate",
                                "name": "Duplicate",
                                "type": "duplicate",
                                "color": "#ffffff",
                            },
                        ],
                        "pageInfo": {
                            "hasNextPage": False,
                            "endCursor": None,
                        },
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            page = await adapter.team_states("team-1")

        self.assertEqual(len(page.nodes), 6)
        self.assertEqual(page.nodes[0].color, "#aaaaaa")
        self.assertEqual(page.nodes[-1].type, "duplicate")
        self.assertEqual(page.nodes[-1].color, "#ffffff")

    async def test_issue_project_id_is_parsed(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            return data_response(
                {
                    "issue": {
                        "id": "issue-1",
                        "identifier": "ENG-1",
                        "title": "Issue",
                        "priority": 4,
                        "updatedAt": None,
                        "state": None,
                        "team": None,
                        "assignee": None,
                        "delegate": None,
                        "parent": None,
                        "project": {"id": "project-1"},
                    }
                }
            )

        async with adapter_for(handler) as adapter:
            issue = await adapter.issue("issue-1")

        self.assertEqual(issue.project_id, "project-1")
        self.assertEqual(issue.priority, 4)
