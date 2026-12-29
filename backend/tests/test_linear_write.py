import json
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from unittest import IsolatedAsyncioTestCase

import httpx

from app.linear import (
    LINEAR_GRAPHQL_ENDPOINT,
    Comment,
    Connection,
    Label,
    LinearConfigurationError,
    LinearGraphQLError,
    LinearInputError,
    LinearReadOnlyClient,
    LinearResponseError,
    LinearWorkspaceMismatchError,
    LinearWriteClient,
    User,
    WorkflowState,
)

Handler = Callable[[httpx.Request], Awaitable[httpx.Response]]


@asynccontextmanager
async def write_client_for(
    handler: Handler,
    *,
    workspace_id: str = "workspace-1",
    access_token: str = "test-token",
) -> AsyncIterator[LinearWriteClient]:
    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        yield LinearWriteClient(
            client,
            access_token=access_token,
            workspace_id=workspace_id,
        )


def request_body(request: httpx.Request) -> dict[str, Any]:
    return json.loads(request.content)


def data_response(data: dict[str, Any]) -> httpx.Response:
    return httpx.Response(
        200,
        json={"data": {"organization": {"id": "workspace-1"}, **data}},
    )


def issue_node(**overrides: Any) -> dict[str, Any]:
    node: dict[str, Any] = {
        "id": "issue-1",
        "identifier": "ENG-1",
        "title": "Issue",
        "priority": 0,
        "updatedAt": "2026-12-19T00:00:00.000Z",
        "state": {"id": "state-1", "name": "Todo", "type": "unstarted"},
        "team": {"id": "team-1"},
        "assignee": None,
        "delegate": None,
        "parent": None,
    }
    node.update(overrides)
    return node


class LinearReadExtrasTest(IsolatedAsyncioTestCase):
    async def test_personal_api_key_uses_raw_authorization_header(self) -> None:
        seen: list[str] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request.headers["authorization"])
            return data_response(
                {"viewer": {"id": "user-1", "name": "Ada", "email": None}}
            )

        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as client:
            adapter = LinearReadOnlyClient(
                client,
                access_token="lin_api_test",
                workspace_id="workspace-1",
            )
            await adapter.current_user()

        self.assertEqual(seen, ["lin_api_test"])

    async def test_labels_users_states_and_comments_parse_connections(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            query = request_body(request)["query"]
            if "ShixuLabels" in query:
                return data_response(
                    {
                        "issueLabels": {
                            "nodes": [
                                {
                                    "id": "label-1",
                                    "name": "Bug",
                                    "color": "#abcdef",
                                    "team": {"id": "team-1"},
                                }
                            ],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                        }
                    }
                )
            if "ShixuUsers" in query:
                return data_response(
                    {
                        "users": {
                            "nodes": [
                                {"id": "user-1", "name": "Ada", "email": None},
                                {"id": "user-2", "name": None, "email": "b@x.test"},
                            ],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                        }
                    }
                )
            if "ShixuTeamStates" in query:
                self.assertEqual(
                    request_body(request)["variables"],
                    {"first": 10, "after": None, "teamId": "team-1"},
                )
                return data_response(
                    {
                        "workflowStates": {
                            "nodes": [
                                {
                                    "id": "state-1",
                                    "name": "In Progress",
                                    "type": "started",
                                    "color": "#123456",
                                }
                            ],
                            "pageInfo": {
                                "hasNextPage": True,
                                "endCursor": "cursor-1",
                            },
                        }
                    }
                )
            if "ShixuComments" in query:
                self.assertEqual(
                    request_body(request)["variables"],
                    {
                        "first": 10,
                        "after": None,
                        "filter": {"issue": {"id": {"eq": "issue-1"}}},
                    },
                )
                return data_response(
                    {
                        "comments": {
                            "nodes": [
                                {
                                    "id": "comment-1",
                                    "body": "Hello",
                                    "issueId": "issue-1",
                                    "createdAt": "2026-12-19T00:00:00.000Z",
                                    "updatedAt": None,
                                    "user": {"id": "user-1", "name": "Ada"},
                                }
                            ],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                        }
                    }
                )
            raise AssertionError("unexpected query")

        async with write_client_for(handler) as adapter:
            labels = await adapter.labels()
            users = await adapter.users()
            states = await adapter.team_states("team-1", page_size=10)
            comments = await adapter.comments("issue-1", page_size=10)

        self.assertEqual(
            labels,
            Connection((Label("label-1", "Bug", "#abcdef", "team-1"),), False, None),
        )
        self.assertEqual(
            users,
            Connection(
                (
                    User("user-1", "Ada", None),
                    User("user-2", None, "b@x.test"),
                ),
                False,
                None,
            ),
        )
        self.assertEqual(
            states,
            Connection(
                (WorkflowState("state-1", "In Progress", "started", "#123456"),),
                True,
                "cursor-1",
            ),
        )
        self.assertEqual(
            comments,
            Connection(
                (
                    Comment(
                        "comment-1",
                        "Hello",
                        "issue-1",
                        "user-1",
                        "Ada",
                        "2026-12-19T00:00:00.000Z",
                        None,
                    ),
                ),
                False,
                None,
            ),
        )

    async def test_extended_issue_fields_parse_and_new_queries_check_workspace(
        self,
    ) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            query = request_body(request)["query"]
            if "ShixuIssues" in query:
                return data_response(
                    {
                        "issues": {
                            "nodes": [
                                issue_node(
                                    id="issue-1",
                                    identifier="ENG-1",
                                    title="First",
                                    description="Details",
                                    dueDate="2026-12-31",
                                    createdAt="2026-12-19T00:00:00.000Z",
                                    url="https://linear.app/x/issue/ENG-1",
                                    labels={
                                        "nodes": [
                                            {
                                                "id": "label-1",
                                                "name": "Bug",
                                                "team": {"id": "team-1"},
                                            }
                                        ]
                                    },
                                    project={"id": "project-1"},
                                )
                            ],
                            "pageInfo": {
                                "hasNextPage": False,
                                "endCursor": None,
                            },
                        }
                    }
                )
            if "ShixuLabels" in query:
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "organization": {"id": "other-workspace"},
                            "issueLabels": {
                                "nodes": [],
                                "pageInfo": {
                                    "hasNextPage": False,
                                    "endCursor": None,
                                },
                            },
                        }
                    },
                )
            raise AssertionError("unexpected query")

        async with write_client_for(handler) as adapter:
            page = await adapter.issues()
            with self.assertRaises(LinearWorkspaceMismatchError):
                await adapter.labels()

        issue = page.issues[0]
        self.assertEqual(issue.description, "Details")
        self.assertEqual(issue.due_date, "2026-12-31")
        self.assertEqual(issue.created_at, "2026-12-19T00:00:00.000Z")
        self.assertEqual(issue.url, "https://linear.app/x/issue/ENG-1")
        self.assertEqual(issue.labels, (Label("label-1", "Bug", team_id="team-1"),))
        self.assertEqual(issue.project_id, "project-1")


class LinearWriteClientTest(IsolatedAsyncioTestCase):
    async def test_create_issue_sends_typed_mutation_and_parses_response(self) -> None:
        requests: list[httpx.Request] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "data": {
                        "issueCreate": {
                            "success": True,
                            "issue": issue_node(
                                title="New issue",
                                description="Body",
                                labels={
                                    "nodes": [
                                        {
                                            "id": "label-1",
                                            "name": "Bug",
                                            "team": {"id": "team-1"},
                                        }
                                    ]
                                },
                                project={"id": "project-1"},
                            ),
                        }
                    }
                },
            )

        async with write_client_for(handler) as adapter:
            issue = await adapter.create_issue(
                title="New issue",
                team_id="team-1",
                description="Body",
                state_id="state-1",
                assignee_id="user-1",
                delegate_id="agent-1",
                priority=2,
                parent_id="parent-1",
                project_id="project-1",
                label_ids=["label-1"],
                due_date="2026-12-31",
            )

        self.assertEqual(issue.title, "New issue")
        self.assertEqual(issue.labels, (Label("label-1", "Bug", team_id="team-1"),))
        self.assertEqual(issue.project_id, "project-1")
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(str(request.url), LINEAR_GRAPHQL_ENDPOINT)
        body = request_body(request)
        self.assertTrue(body["query"].lstrip().startswith("mutation ShixuIssueCreate"))
        self.assertEqual(
            body["variables"],
            {
                "input": {
                    "title": "New issue",
                    "teamId": "team-1",
                    "description": "Body",
                    "stateId": "state-1",
                    "assigneeId": "user-1",
                    "delegateId": "agent-1",
                    "priority": 2,
                    "parentId": "parent-1",
                    "projectId": "project-1",
                    "labelIds": ["label-1"],
                    "dueDate": "2026-12-31",
                }
            },
        )

    async def test_create_issue_rejects_invalid_inputs_before_request(self) -> None:
        requests = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            return httpx.Response(500)

        async with write_client_for(handler) as adapter:
            bad_calls = [
                {"title": " ", "team_id": "team-1"},
                {"title": "x" * 256, "team_id": "team-1"},
                {"title": "t", "team_id": "team 1"},
                {"title": "t", "team_id": "team-1", "priority": 5},
                {"title": "t", "team_id": "team-1", "priority": True},
                {"title": "t", "team_id": "team-1", "due_date": "2026-02-30"},
                {"title": "t", "team_id": "team-1", "due_date": "2026-1-1"},
                {
                    "title": "t",
                    "team_id": "team-1",
                    "label_ids": ["label-1", "label-1"],
                },
                {"title": "t", "team_id": "team-1", "state_id": "state\n1"},
                {"title": "t", "team_id": "team-1", "project_id": "project 1"},
            ]
            for kwargs in bad_calls:
                with self.subTest(kwargs=kwargs):
                    with self.assertRaises(LinearInputError):
                        await adapter.create_issue(**kwargs)

        self.assertEqual(requests, 0)

    async def test_create_project_sends_typed_mutation_and_parses_response(
        self,
    ) -> None:
        requests: list[httpx.Request] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "data": {
                        "projectCreate": {
                            "success": True,
                            "project": {
                                "id": "project-2",
                                "name": "新项目",
                                "color": "#5E6AD2",
                            },
                        }
                    }
                },
            )

        async with write_client_for(handler) as adapter:
            project = await adapter.create_project(
                name=" 新项目 ",
                team_id="team-1",
                description="项目说明",
                color="#5E6AD2",
            )

        self.assertEqual(project.id, "project-2")
        self.assertEqual(project.name, "新项目")
        self.assertEqual(project.color, "#5E6AD2")
        self.assertEqual(len(requests), 1)
        body = request_body(requests[0])
        self.assertTrue(
            body["query"].lstrip().startswith("mutation ShixuProjectCreate")
        )
        self.assertEqual(
            body["variables"],
            {
                "input": {
                    "name": "新项目",
                    "teamIds": ["team-1"],
                    "description": "项目说明",
                    "color": "#5E6AD2",
                }
            },
        )

    async def test_create_project_rejects_invalid_inputs_before_request(self) -> None:
        requests = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            return httpx.Response(500)

        async with write_client_for(handler) as adapter:
            bad_calls = [
                {"name": " ", "team_id": "team-1"},
                {"name": "x" * 256, "team_id": "team-1"},
                {"name": "项目\n", "team_id": "team-1"},
                {"name": "项目", "team_id": "team 1"},
                {"name": "项目", "team_id": "team-1", "color": "red"},
                {"name": "项目", "team_id": "team-1", "color": "#12345"},
            ]
            for kwargs in bad_calls:
                with self.subTest(kwargs=kwargs):
                    with self.assertRaises(LinearInputError):
                        await adapter.create_project(**kwargs)

        self.assertEqual(requests, 0)

    async def test_update_issue_only_sends_provided_and_clears_nulls(self) -> None:
        requests: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request_body(request)["variables"])
            return httpx.Response(
                200,
                json={
                    "data": {
                        "issueUpdate": {
                            "success": True,
                            "issue": issue_node(title="Updated"),
                        }
                    }
                },
            )

        async with write_client_for(handler) as adapter:
            await adapter.update_issue(
                "issue-1",
                title="Updated",
                description=None,
                project_id=None,
                priority=None,
                label_ids=None,
                due_date=None,
            )
            with self.assertRaises(LinearInputError):
                await adapter.update_issue("issue-1")
            with self.assertRaises(LinearInputError):
                await adapter.update_issue("issue-1", state_id=None)
            with self.assertRaises(LinearInputError):
                await adapter.update_issue("issue-1", priority=5)
            with self.assertRaises(LinearInputError):
                await adapter.update_issue("issue-1", project_id="project 1")

        self.assertEqual(
            requests,
            [
                {
                    "id": "issue-1",
                    "input": {
                        "title": "Updated",
                        "description": "",
                        "projectId": None,
                        "priority": 0,
                        "labelIds": [],
                        "dueDate": None,
                    },
                }
            ],
        )

    async def test_delete_and_comment_create_use_typed_mutations(self) -> None:
        requests: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            requests.append(body)
            query = body["query"]
            if "issueDelete" in query:
                return httpx.Response(
                    200,
                    json={"data": {"issueDelete": {"success": True}}},
                )
            if "commentCreate" in query:
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "commentCreate": {
                                "success": True,
                                "comment": {
                                    "id": "comment-1",
                                    "body": "Nice",
                                    "issueId": "issue-1",
                                    "createdAt": None,
                                    "updatedAt": None,
                                    "user": {"id": "user-1", "name": "Ada"},
                                },
                            }
                        }
                    },
                )
            raise AssertionError("unexpected query")

        comment_id = str(uuid.uuid4())
        async with write_client_for(handler) as adapter:
            self.assertTrue(await adapter.delete_issue("issue-1"))
            comment = await adapter.create_comment(
                "issue-1", body="Nice", id=comment_id
            )
            with self.assertRaises(LinearInputError):
                await adapter.create_comment("issue-1", body=" ")
            with self.assertRaises(LinearInputError):
                await adapter.create_comment("issue-1", body="x", id="not-a-uuid")

        self.assertEqual(
            comment,
            Comment("comment-1", "Nice", "issue-1", "user-1", "Ada", None, None),
        )
        self.assertEqual(requests[0]["variables"], {"id": "issue-1"})
        self.assertEqual(
            requests[1]["variables"],
            {
                "input": {
                    "issueId": "issue-1",
                    "body": "Nice",
                    "id": comment_id,
                }
            },
        )

    async def test_mutation_errors_are_sanitized_and_refused(self) -> None:
        secret = "SECRET-UPSTREAM"

        async def graphql_error(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"errors": [{"message": secret}]})

        async with write_client_for(graphql_error) as adapter:
            with self.assertRaises(LinearGraphQLError) as caught:
                await adapter.delete_issue("issue-1")
        message = str(caught.exception)
        self.assertNotIn(secret, message)
        self.assertNotIn("test-token", message)

        async def failed_payload(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"data": {"issueDelete": {"success": False}}},
            )

        async with write_client_for(failed_payload) as adapter:
            with self.assertRaises(LinearResponseError):
                await adapter.delete_issue("issue-1")

        async def ok(request: httpx.Request) -> httpx.Response:
            raise AssertionError("unexpected request")

        async with write_client_for(ok) as adapter:
            with self.assertRaises(LinearConfigurationError):
                await adapter._mutate("mutation Evil { hack }", {})


class LinearRelationsAndLabelsTest(IsolatedAsyncioTestCase):
    async def test_issue_parses_relations_time_and_sort_fields(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            self.assertIn("inverseRelations", body["query"])
            return data_response(
                {
                    "issue": issue_node(
                        startedAt="2026-12-19T01:00:00.000Z",
                        completedAt=None,
                        sortOrder=-120.5,
                        inverseRelations={
                            "nodes": [
                                {
                                    "id": "relation-1",
                                    "type": "blocks",
                                    "issue": {"id": "issue-blocker"},
                                },
                                {
                                    "id": "relation-2",
                                    "type": "related",
                                    "issue": {"id": "issue-other"},
                                },
                            ]
                        },
                    )
                }
            )

        async with write_client_for(handler) as adapter:
            issue = await adapter.issue("issue-1")

        self.assertEqual(issue.started_at, "2026-12-19T01:00:00.000Z")
        self.assertIsNone(issue.completed_at)
        self.assertEqual(issue.sort_order, -120.5)
        self.assertEqual(issue.blocked_by_ids, ("issue-blocker",))

    async def test_update_issue_sends_sort_order(self) -> None:
        requests: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request_body(request)["variables"])
            return data_response(
                {"issueUpdate": {"success": True, "issue": issue_node()}}
            )

        async with write_client_for(handler) as adapter:
            await adapter.update_issue("issue-1", sort_order=12.25)
            with self.assertRaises(LinearInputError):
                await adapter.update_issue("issue-1", sort_order=None)

        self.assertEqual(
            requests,
            [{"id": "issue-1", "input": {"sortOrder": 12.25}}],
        )

    async def test_create_label_uses_typed_mutation(self) -> None:
        requests: list[dict[str, Any]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            requests.append(body)
            self.assertIn("issueLabelCreate", body["query"])
            return data_response(
                {
                    "issueLabelCreate": {
                        "success": True,
                        "issueLabel": {
                            "id": "label-new",
                            "name": "Ops",
                            "color": "#abc",
                            "team": {"id": "team-1"},
                        },
                    }
                }
            )

        async with write_client_for(handler) as adapter:
            label = await adapter.create_label(" Ops ", team_id="team-1")
            with self.assertRaises(LinearInputError):
                await adapter.create_label("")

        self.assertEqual(label, Label("label-new", "Ops", "#abc", "team-1"))
        self.assertEqual(
            requests[0]["variables"],
            {"input": {"name": "Ops", "teamId": "team-1"}},
        )

    async def test_update_and_archive_label_use_typed_mutations(self) -> None:
        requests: list[tuple[str, dict[str, Any]]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            query = body["query"]
            requests.append((query, body["variables"]))
            if "ShixuIssueLabelUpdate" in query:
                return data_response(
                    {
                        "issueLabelUpdate": {
                            "success": True,
                            "issueLabel": {
                                "id": "label-1",
                                "name": "Type",
                                "color": "#abc",
                                "team": {"id": "team-1"},
                                "isGroup": False,
                                "parent": (
                                    {"id": "group-1"}
                                    if body["variables"]["input"].get("parentId")
                                    == "group-1"
                                    else None
                                ),
                                "groupType": None,
                            },
                        }
                    }
                )
            return data_response(
                {
                    "issueLabelRetire": {
                        "success": True,
                        "issueLabel": {
                            "id": "label-1",
                            "name": "Type",
                            "color": "#abc",
                            "team": {"id": "team-1"},
                            "isGroup": False,
                            "parent": {"id": "group-1"},
                            "archivedAt": "2026-12-19T00:00:00.000Z",
                            "groupType": None,
                        },
                    }
                }
            )

        async with write_client_for(handler) as adapter:
            updated = await adapter.update_label(
                "label-1", name="Type", parent_id="group-1"
            )
            cleared = await adapter.update_label("label-1", parent_id=None)
            archived = await adapter.archive_label("label-1")
            with self.assertRaises(LinearInputError):
                await adapter.update_label("label-1")
            with self.assertRaises(LinearInputError):
                await adapter.create_label(
                    "Nested group", is_group=True, parent_id="g1"
                )

        self.assertEqual(
            updated,
            Label("label-1", "Type", "#abc", "team-1", parent_id="group-1"),
        )
        self.assertEqual(cleared.parent_id, None)
        self.assertEqual(archived.archived_at, "2026-12-19T00:00:00.000Z")
        self.assertEqual(
            requests[0][1],
            {"id": "label-1", "input": {"name": "Type", "parentId": "group-1"}},
        )
        self.assertEqual(requests[1][1], {"id": "label-1", "input": {"parentId": None}})
        self.assertIn("issueLabelRetire", requests[2][0])
        self.assertEqual(requests[2][1], {"id": "label-1"})

    async def test_issue_labels_drop_archived_and_group_entries(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            return data_response(
                {
                    "issue": issue_node(
                        labels={
                            "nodes": [
                                {
                                    "id": "label-active",
                                    "name": "Bug",
                                    "color": "#eb5757",
                                    "team": None,
                                    "isGroup": False,
                                    "parent": None,
                                    "archivedAt": None,
                                },
                                {
                                    "id": "label-archived",
                                    "name": "Old",
                                    "color": None,
                                    "team": None,
                                    "isGroup": False,
                                    "parent": None,
                                    "archivedAt": "2026-12-19T00:00:00.000Z",
                                },
                                {
                                    "id": "group-type",
                                    "name": "Type",
                                    "color": None,
                                    "team": None,
                                    "isGroup": True,
                                    "parent": None,
                                    "archivedAt": None,
                                    "groupType": "singleSelect",
                                },
                            ]
                        }
                    )
                }
            )

        async with write_client_for(handler) as adapter:
            parsed = await adapter.issue("issue-1")

        self.assertEqual(
            parsed.labels,
            (Label("label-active", "Bug", "#eb5757", None),),
        )

    async def test_set_blocked_by_creates_and_deletes_relations(self) -> None:
        calls: list[tuple[str, dict[str, Any]]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            body = request_body(request)
            query = body["query"]
            calls.append((query, body["variables"]))
            if "ShixuIssueRelations" in query:
                return data_response(
                    {
                        "issue": {
                            "inverseRelations": {
                                "nodes": [
                                    {
                                        "id": "relation-remove",
                                        "type": "blocks",
                                        "issue": {"id": "blocker-old"},
                                    },
                                    {
                                        "id": "relation-keep",
                                        "type": "blocks",
                                        "issue": {"id": "blocker-keep"},
                                    },
                                ]
                            }
                        }
                    }
                )
            if "issueRelationDelete" in query:
                return data_response({"issueRelationDelete": {"success": True}})
            if "issueRelationCreate" in query:
                return data_response(
                    {
                        "issueRelationCreate": {
                            "success": True,
                            "issueRelation": {
                                "id": "relation-new",
                                "type": "blocks",
                            },
                        }
                    }
                )
            if "ShixuIssue(" in query:
                return data_response({"issue": issue_node()})
            raise AssertionError("unexpected query")

        async with write_client_for(handler) as adapter:
            issue = await adapter.set_blocked_by(
                "issue-1", ["blocker-keep", "blocker-new"]
            )
            with self.assertRaises(LinearInputError):
                await adapter.set_blocked_by("issue-1", ["issue-1"])

        self.assertEqual(issue.id, "issue-1")
        mutations = [query for query, _ in calls if "mutation " in query]
        self.assertEqual(len(mutations), 2)
        delete_vars = [vars for query, vars in calls if "issueRelationDelete" in query]
        create_vars = [vars for query, vars in calls if "issueRelationCreate" in query]
        self.assertEqual(delete_vars, [{"id": "relation-remove"}])
        self.assertEqual(
            create_vars,
            [
                {
                    "input": {
                        "type": "blocks",
                        "issueId": "blocker-new",
                        "relatedIssueId": "issue-1",
                    }
                }
            ],
        )
