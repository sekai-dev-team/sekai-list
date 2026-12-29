from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.linear import (
    Comment,
    Connection,
    Issue,
    Label,
    LinearConfigurationError,
    LinearGraphQLError,
    LinearHTTPError,
    LinearInputError,
    LinearResponseError,
    LinearTransportError,
    LinearWorkspaceMismatchError,
    Project,
    Team,
    TeamPage,
    User,
    Viewer,
    WorkflowState,
)
from app.linear_api import SESSION_HEADER, get_linear_client
from app.linear_session import account_store
from app.main import app


def make_issue(**overrides: Any) -> Issue:
    values: dict[str, Any] = {
        "id": "issue-1",
        "identifier": "ENG-1",
        "title": "First issue",
        "state_id": "state-1",
        "state_name": "Todo",
        "state_type": "unstarted",
        "team_id": "team-1",
        "assignee_id": None,
        "delegate_id": None,
        "parent_id": None,
        "priority": 0,
        "updated_at": "2026-12-19T00:00:00.000Z",
        "description": "Details",
        "due_date": "2026-12-31",
        "created_at": "2026-12-18T00:00:00.000Z",
        "url": "https://linear.app/x/issue/ENG-1",
        "labels": (Label("label-1", "Bug"),),
        "project_id": "project-1",
    }
    values.update(overrides)
    return Issue(**values)


class FakeLinearClient:
    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []

    async def current_user(self) -> Viewer:
        self.calls.append(("viewer",))
        return Viewer("user-1", "Ada", "ada@example.test", "workspace-1")

    async def teams(self, *, page_size: int, after: str | None) -> TeamPage:
        self.calls.append(("teams", page_size, after))
        return TeamPage((Team("team-1", "ENG", "Engineering"),), True, "cursor-1")

    async def team_states(
        self, team_id: str, *, page_size: int, after: str | None
    ) -> Connection[WorkflowState]:
        self.calls.append(("team_states", team_id, page_size, after))
        return Connection(
            (WorkflowState("state-1", "Todo", "unstarted", "#123456"),), False, None
        )

    async def labels(
        self,
        *,
        team_id: str | None = None,
        page_size: int,
        after: str | None,
    ) -> Connection[Label]:
        self.calls.append(("labels", team_id, page_size, after))
        return Connection((Label("label-1", "Bug", "#ff0000", team_id),), False, None)

    async def projects(
        self,
        *,
        team_id: str | None = None,
        page_size: int,
        after: str | None,
    ) -> Connection[Project]:
        self.calls.append(("projects", team_id, page_size, after))
        return Connection(
            (Project("project-1", "Project One", "#00ff00"),), True, "cursor-2"
        )

    async def users(self, *, page_size: int, after: str | None) -> Connection[User]:
        self.calls.append(("users", page_size, after))
        return Connection((User("user-1", "Ada", None),), False, None)

    async def issues(
        self,
        *,
        team_id: str | None,
        page_size: int,
        after: str | None,
    ) -> Any:
        self.calls.append(("issues", team_id, page_size, after))
        page = SimpleNamespace(
            issues=(make_issue(),),
            has_next_page=False,
            end_cursor=None,
        )
        return page

    async def create_issue(self, **kwargs: Any) -> Issue:
        self.calls.append(("create_issue", kwargs))
        return make_issue(id="issue-new", identifier="ENG-9", title=kwargs["title"])

    async def update_issue(self, issue_id: str, **kwargs: Any) -> Issue:
        self.calls.append(("update_issue", issue_id, kwargs))
        return make_issue(title=kwargs.get("title", "First issue"))

    async def delete_issue(self, issue_id: str) -> bool:
        self.calls.append(("delete_issue", issue_id))
        return True

    async def comments(
        self,
        issue_id: str,
        *,
        page_size: int,
        after: str | None,
    ) -> Connection[Comment]:
        self.calls.append(("comments", issue_id, page_size, after))
        return Connection(
            (
                Comment(
                    "comment-1",
                    "Hello",
                    issue_id,
                    "user-1",
                    "Ada",
                    "2026-12-19T00:00:00.000Z",
                    None,
                ),
            ),
            False,
            None,
        )

    async def create_comment(
        self, issue_id: str, *, body: str, id: str | None
    ) -> Comment:
        self.calls.append(("create_comment", issue_id, body, id))
        return Comment("comment-2", body, issue_id, "user-1", "Ada", None, None)

    async def create_label(
        self,
        name: str,
        *,
        team_id: str | None = None,
        parent_id: str | None = None,
        is_group: bool = False,
        group_type: str | None = None,
    ) -> Label:
        self.calls.append(
            ("create_label", name, team_id, parent_id, is_group, group_type)
        )
        return Label(
            "label-2",
            name,
            "#abcdef",
            team_id,
            is_group=is_group,
            parent_id=parent_id,
            group_type=group_type,
        )

    async def update_label(
        self,
        label_id: str,
        *,
        name: str | None = None,
        parent_id: str | None = None,
    ) -> Label:
        self.calls.append(("update_label", label_id, name, parent_id))
        return Label(
            label_id,
            name or "Ops",
            "#abcdef",
            "team-1",
            parent_id=parent_id,
        )

    async def archive_label(self, label_id: str) -> Label:
        self.calls.append(("archive_label", label_id))
        return Label(label_id, "Ops", "#abcdef", "team-1", archived_at="2026-12-19")

    async def set_blocked_by(self, issue_id: str, blocked_by_ids: list[str]) -> Issue:
        self.calls.append(("set_blocked_by", issue_id, blocked_by_ids))
        return make_issue(blocked_by_ids=tuple(blocked_by_ids))


class FakeClientTestBase(TestCase):
    def setUp(self) -> None:
        super().setUp()
        self.fake = FakeLinearClient()

        def override() -> FakeLinearClient:
            return self.fake

        self.addCleanup(app.dependency_overrides.clear)
        app.dependency_overrides[get_linear_client] = override
        self.client = TestClient(app)


class LinearStatusTest(TestCase):
    def test_status_is_public_configuration_probe_without_default_key(self) -> None:
        settings = SimpleNamespace(linear_workspace_id=None)
        with patch("app.linear_api.get_settings", return_value=settings):
            with TestClient(app) as client:
                status = client.get("/api/v1/linear/status")
                unauth = client.get("/api/v1/linear/viewer")
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json(), {"configured": False, "workspace_id": None})
        self.assertEqual(unauth.status_code, 401)
        self.assertEqual(unauth.json(), {"detail": "Authentication required."})

    def test_configured_status_reports_only_workspace(self) -> None:
        settings = SimpleNamespace(linear_workspace_id="workspace-1")
        with patch("app.linear_api.get_settings", return_value=settings):
            with TestClient(app) as client:
                status = client.get("/api/v1/linear/status")
        self.assertEqual(status.status_code, 200)
        self.assertEqual(
            status.json(), {"configured": True, "workspace_id": "workspace-1"}
        )
        self.assertNotIn("lin_api", status.text)


class LinearReadApiTest(FakeClientTestBase):
    def test_read_endpoints_return_mapped_linear_data(self) -> None:
        base = "/api/v1/linear"
        viewer = self.client.get(f"{base}/viewer")
        teams = self.client.get(f"{base}/teams?page_size=10&after=cursor-0")
        states = self.client.get(f"{base}/teams/team-1/states?page_size=5")
        labels = self.client.get(f"{base}/labels?team_id=team-1")
        projects = self.client.get(f"{base}/projects?team_id=team-1&page_size=5")
        users = self.client.get(f"{base}/users")
        issues = self.client.get(
            f"{base}/issues?team_id=team-1&page_size=10&after=cursor-1"
        )
        comments = self.client.get(f"{base}/issues/issue-1/comments?page_size=20")

        self.assertEqual(viewer.status_code, 200)
        self.assertEqual(
            viewer.json(),
            {
                "id": "user-1",
                "name": "Ada",
                "email": "ada@example.test",
                "workspace_id": "workspace-1",
            },
        )
        self.assertEqual(
            teams.json(),
            {
                "teams": [{"id": "team-1", "key": "ENG", "name": "Engineering"}],
                "has_next_page": True,
                "end_cursor": "cursor-1",
            },
        )
        self.assertEqual(
            states.json(),
            {
                "states": [
                    {
                        "id": "state-1",
                        "name": "Todo",
                        "type": "unstarted",
                        "color": "#123456",
                    }
                ],
                "has_next_page": False,
                "end_cursor": None,
            },
        )
        self.assertEqual(
            labels.json(),
            {
                "labels": [
                    {
                        "id": "label-1",
                        "name": "Bug",
                        "color": "#ff0000",
                        "team_id": "team-1",
                        "is_group": False,
                        "parent_id": None,
                        "group_type": None,
                    }
                ],
                "has_next_page": False,
                "end_cursor": None,
            },
        )
        self.assertEqual(
            projects.json(),
            {
                "projects": [
                    {
                        "id": "project-1",
                        "name": "Project One",
                        "color": "#00ff00",
                    }
                ],
                "has_next_page": True,
                "end_cursor": "cursor-2",
            },
        )
        self.assertEqual(
            users.json(),
            {
                "users": [
                    {
                        "id": "user-1",
                        "name": "Ada",
                        "email": None,
                        "active": True,
                        "guest": False,
                        "is_me": False,
                        "is_assignable": False,
                        "supports_agent_sessions": False,
                        "app": False,
                    }
                ],
                "has_next_page": False,
                "end_cursor": None,
            },
        )
        issue = issues.json()["issues"][0]
        self.assertEqual(issue["identifier"], "ENG-1")
        self.assertEqual(issue["description"], "Details")
        self.assertEqual(issue["due_date"], "2026-12-31")
        self.assertEqual(issue["url"], "https://linear.app/x/issue/ENG-1")
        self.assertEqual(
            issue["labels"],
            [
                {
                    "id": "label-1",
                    "name": "Bug",
                    "color": None,
                    "team_id": None,
                    "is_group": False,
                    "parent_id": None,
                    "group_type": None,
                }
            ],
        )
        self.assertEqual(issue["project_id"], "project-1")
        self.assertEqual(issue["priority"], 0)
        self.assertEqual(issue["started_at"], None)
        self.assertEqual(issue["completed_at"], None)
        self.assertEqual(issue["sort_order"], None)
        self.assertEqual(issue["blocked_by_ids"], [])
        self.assertEqual(
            comments.json(),
            {
                "comments": [
                    {
                        "id": "comment-1",
                        "body": "Hello",
                        "issue_id": "issue-1",
                        "user_id": "user-1",
                        "user_name": "Ada",
                        "created_at": "2026-12-19T00:00:00.000Z",
                        "updated_at": None,
                    }
                ],
                "has_next_page": False,
                "end_cursor": None,
            },
        )
        self.assertEqual(
            self.fake.calls,
            [
                ("viewer",),
                ("teams", 10, "cursor-0"),
                ("team_states", "team-1", 5, None),
                ("labels", "team-1", 50, None),
                ("projects", "team-1", 5, None),
                ("users", 50, None),
                ("issues", "team-1", 10, "cursor-1"),
                ("comments", "issue-1", 20, None),
            ],
        )


class LinearWriteApiTest(FakeClientTestBase):
    def test_write_endpoints_forward_expected_payloads(self) -> None:
        base = "/api/v1/linear"
        created = self.client.post(
            f"{base}/issues",
            json={
                "title": "New issue",
                "team_id": "team-1",
                "description": "Details",
                "priority": 2,
                "project_id": "project-1",
                "label_ids": ["label-1"],
                "due_date": "2026-12-31",
            },
        )
        updated = self.client.patch(
            f"{base}/issues/issue-1",
            json={
                "title": "Updated",
                "description": None,
                "project_id": None,
                "priority": 4,
            },
        )
        deleted = self.client.delete(f"{base}/issues/issue-1")
        comment = self.client.post(
            f"{base}/issues/issue-1/comments",
            json={"body": "Nice", "id": "6d2d8b2e-7ff5-4f34-9f1e-3a1b2c3d4e5f"},
        )

        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["issue"]["identifier"], "ENG-9")
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["issue"]["title"], "Updated")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"success": True})
        self.assertEqual(comment.status_code, 201)
        self.assertEqual(comment.json()["comment"]["body"], "Nice")
        self.assertEqual(
            self.fake.calls,
            [
                (
                    "create_issue",
                    {
                        "title": "New issue",
                        "team_id": "team-1",
                        "description": "Details",
                        "state_id": None,
                        "assignee_id": None,
                        "delegate_id": None,
                        "priority": 2,
                        "parent_id": None,
                        "project_id": "project-1",
                        "label_ids": ["label-1"],
                        "due_date": "2026-12-31",
                    },
                ),
                (
                    "update_issue",
                    "issue-1",
                    {
                        "title": "Updated",
                        "description": None,
                        "project_id": None,
                        "priority": 4,
                    },
                ),
                ("delete_issue", "issue-1"),
                (
                    "create_comment",
                    "issue-1",
                    "Nice",
                    "6d2d8b2e-7ff5-4f34-9f1e-3a1b2c3d4e5f",
                ),
            ],
        )

    def test_relation_label_and_sort_endpoints_forward_payloads(self) -> None:
        base = "/api/v1/linear"
        label = self.client.post(
            f"{base}/labels", json={"name": "Ops", "team_id": "team-1"}
        )
        group = self.client.post(
            f"{base}/labels",
            json={
                "name": "Type",
                "is_group": True,
                "group_type": "multiSelect",
            },
        )
        moved = self.client.patch(
            f"{base}/labels/label-2",
            json={"name": "Operations", "parent_id": "group-1"},
        )
        archived = self.client.post(f"{base}/labels/label-2/archive")
        deps = self.client.put(
            f"{base}/issues/issue-1/dependencies",
            json={"blocked_by_ids": ["issue-2"]},
        )
        updated = self.client.patch(f"{base}/issues/issue-1", json={"sort_order": 12.5})

        self.assertEqual(label.status_code, 201)
        self.assertEqual(label.json()["label"]["name"], "Ops")
        self.assertEqual(group.status_code, 201)
        self.assertTrue(group.json()["label"]["is_group"])
        self.assertEqual(group.json()["label"]["group_type"], "multiSelect")
        self.assertEqual(moved.status_code, 200)
        self.assertEqual(moved.json()["label"]["parent_id"], "group-1")
        self.assertEqual(archived.status_code, 200)
        self.assertEqual(deps.status_code, 200)
        self.assertEqual(deps.json()["issue"]["blocked_by_ids"], ["issue-2"])
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(
            self.fake.calls,
            [
                ("create_label", "Ops", "team-1", None, False, None),
                ("create_label", "Type", None, None, True, "multiSelect"),
                ("update_label", "label-2", "Operations", "group-1"),
                ("archive_label", "label-2"),
                ("set_blocked_by", "issue-1", ["issue-2"]),
                ("update_issue", "issue-1", {"sort_order": 12.5}),
            ],
        )

    def test_invalid_payloads_are_rejected_before_calls(self) -> None:
        base = "/api/v1/linear"
        self.assertEqual(
            self.client.post(f"{base}/issues", json={"title": "No team"}).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                f"{base}/issues",
                json={"title": "Extra", "team_id": "team-1", "unknown": True},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.patch(f"{base}/issues/issue-1", json={}).status_code,
            422,
        )
        for value in (5, -1, True, "2", 2.0):
            with self.subTest(priority=value):
                self.assertEqual(
                    self.client.patch(
                        f"{base}/issues/issue-1", json={"priority": value}
                    ).status_code,
                    422,
                )
        self.assertEqual(self.fake.calls, [])


class RaisingClient:
    def __init__(self, error: Exception) -> None:
        self.error = error

    async def current_user(self) -> Viewer:
        raise self.error


class LinearErrorMappingTest(TestCase):
    def test_linear_errors_map_to_safe_http_errors(self) -> None:
        cases = [
            (
                LinearConfigurationError("SECRET-CONFIG"),
                503,
                "Linear is not configured correctly.",
            ),
            (
                LinearInputError("Invalid Linear issue title."),
                422,
                "Invalid Linear issue title.",
            ),
            (
                LinearHTTPError(401),
                401,
                "Linear authentication failed or access was denied.",
            ),
            (
                LinearHTTPError(429),
                503,
                "Linear API rate limit reached; try again later.",
            ),
            (LinearHTTPError(500), 502, "Linear API request failed."),
            (
                LinearWorkspaceMismatchError("SECRET-WORKSPACE"),
                502,
                "Linear workspace validation failed.",
            ),
            (
                LinearTransportError("SECRET-TRANSPORT"),
                504,
                "Linear API is unreachable.",
            ),
            (
                LinearGraphQLError("SECRET-GRAPHQL"),
                502,
                "Linear API rejected the request.",
            ),
            (LinearResponseError("SECRET-RESPONSE"), 502, "Linear API request failed."),
        ]
        self.addCleanup(app.dependency_overrides.clear)
        for error, status_code, detail in cases:
            with self.subTest(error=type(error).__name__):
                client = RaisingClient(error)

                def override() -> RaisingClient:
                    return client

                app.dependency_overrides[get_linear_client] = override
                with TestClient(app) as test_client:
                    response = test_client.get("/api/v1/linear/viewer")
                self.assertEqual(response.status_code, status_code)
                self.assertEqual(response.json(), {"detail": detail})
                self.assertNotIn("SECRET", response.text)


class LinearAuthTest(TestCase):
    def setUp(self) -> None:
        super().setUp()
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.credentials = {"username": "Ada", "password": "private-example-password"}
        self.addCleanup(app.dependency_overrides.clear)
        self.settings = SimpleNamespace(
            linear_workspace_id="workspace-1",
            linear_session_ttl_seconds=1800,
            account_db=Path(tmp.name) / "database",
            account_key_file=Path(tmp.name) / "test.key",
        )
        self.store = account_store(
            self.settings.account_db, self.settings.account_key_file
        )
        settings_patch = patch(
            "app.linear_api.get_settings", return_value=self.settings
        )
        settings_patch.start()
        self.addCleanup(settings_patch.stop)
        self.viewer = Viewer("user-1", "Ada", "ada@example.test", "workspace-1")
        self.login_mock = AsyncMock(return_value=self.viewer)
        login_patch = patch("app.linear_api._fetch_login_viewer", new=self.login_mock)
        login_patch.start()
        self.addCleanup(login_patch.stop)

    def test_password_login_after_restart_and_binding_guards(self) -> None:
        data = {**self.credentials, "api_key": "lin_api_personal_secret"}
        with TestClient(app) as client:
            base = "/api/v1/linear/"
            first = client.post(base + "register", json=data).json()
            self.assertEqual(first["username"], "ada")
            self.assertNotIn(data["password"], str(first))
            self.assertNotIn(data["api_key"], str(first))
            account_store.cache_clear()
            self.assertEqual(
                client.post(
                    base + "login", json={"api_key": data["api_key"]}
                ).status_code,
                422,
            )
            self.assertEqual(
                client.post(
                    base + "login",
                    json={**self.credentials, "password": "wrong-password"},
                ).status_code,
                401,
            )
            second = client.post(base + "login", json=self.credentials).json()
            self.login_mock.assert_awaited_with(data["api_key"], "workspace-1")
            self.assertNotEqual(first["token"], second["token"])
            self.assertEqual(
                client.post(
                    base + "register", json={**data, "username": "other"}
                ).status_code,
                409,
            )
            self.login_mock.return_value = Viewer("user-2", "Bo", None, "workspace-1")
            self.assertEqual(client.post(base + "register", json=data).status_code, 409)
            self.assertEqual(client.post(base + "rebind", json=data).status_code, 409)
            self.assertIsNotNone(self.store.resolve(first["token"]))
            self.login_mock.return_value = self.viewer
            data["api_key"] = "lin_api_new_key"
            changed = client.post(base + "rebind", json=data).json()
            self.assertIsNone(self.store.resolve(first["token"]))
            self.assertIsNone(self.store.resolve(second["token"]))
            self.assertEqual(
                self.store.resolve(changed["token"]).api_key, data["api_key"]
            )
            self.assertEqual(
                client.post(base + "login", json=self.credentials).status_code, 200
            )
            self.login_mock.assert_awaited_with(data["api_key"], "workspace-1")

    def test_binding_validation_never_echoes_secrets(self) -> None:
        with TestClient(app) as client:
            for route in ("register", "rebind", "login"):
                invalid = {
                    **self.credentials,
                    "username": "!",
                    "api_key": "sensitive-key",
                }
                result = client.post("/api/v1/linear/" + route, json=invalid)
                self.assertEqual(result.status_code, 422)
                self.assertNotIn(invalid["password"], result.text)
                self.assertNotIn(invalid["api_key"], result.text)

    def test_two_users_keep_independent_credentials_and_logout(self) -> None:
        keys = ["lin_api_first_personal_key", "lin_api_second_personal_key"]
        users = [self.viewer, Viewer("user-2", "Bo", "bo@example.test", "workspace-1")]
        self.login_mock.side_effect = users
        with (
            TestClient(app) as client,
            patch("app.linear_api.LinearWriteClient") as factory,
        ):
            headers = [
                {
                    SESSION_HEADER: client.post(
                        "/api/v1/linear/register",
                        json={
                            **self.credentials,
                            "username": f"user{i}",
                            "api_key": key,
                        },
                    ).json()["token"]
                }
                for i, key in enumerate(keys)
            ]
            self.assertNotEqual(headers[0], headers[1])
            for index in (0, 1, 0, 1):
                factory.return_value.current_user = AsyncMock(return_value=users[index])
                response = client.get("/api/v1/linear/viewer", headers=headers[index])
                self.assertEqual(response.json()["id"], users[index].id)
                self.assertEqual(factory.call_args.kwargs["access_token"], keys[index])
            self.assertEqual(
                client.post("/api/v1/linear/logout", headers=headers[0]).status_code,
                200,
            )
            self.assertEqual(
                client.get("/api/v1/linear/viewer", headers=headers[0]).status_code, 401
            )
            self.assertEqual(
                client.get("/api/v1/linear/viewer", headers=headers[1]).status_code, 200
            )
            self.assertEqual(factory.call_args.kwargs["access_token"], keys[1])

    def test_login_sets_header_token_with_ttl_and_logout_revokes_it(self) -> None:
        api_key = "lin_api_personal_secret_for_test"
        network_viewer = AsyncMock(return_value=self.viewer)
        with (
            patch("app.linear.LinearWriteClient.current_user", new=network_viewer),
            TestClient(app) as client,
        ):
            missing = client.get("/api/v1/linear/viewer")
            login = client.post(
                "/api/v1/linear/register", json={**self.credentials, "api_key": api_key}
            )
            self.assertEqual(missing.status_code, 401)
            self.assertEqual(login.status_code, 200)
            payload = login.json()
            self.assertEqual(payload["expires_in"], 1800)
            self.assertEqual(payload["viewer"]["id"], "user-1")
            self.assertTrue(payload["token"])
            self.assertNotIn(api_key, login.text)
            self.assertIsNone(login.headers.get("set-cookie"))
            self.login_mock.assert_awaited_once_with(api_key, "workspace-1")

            session = self.store.resolve(payload["token"])
            self.assertIsNotNone(session)
            assert session is not None
            self.assertEqual(session.api_key, api_key)
            self.assertEqual(session.workspace_id, "workspace-1")

            headers = {SESSION_HEADER: payload["token"]}
            bearer = client.get(
                "/api/v1/linear/viewer",
                headers={"Authorization": f"Bearer {payload['token']}"},
            )
            self.assertEqual(bearer.status_code, 401)
            viewer = client.get("/api/v1/linear/viewer", headers=headers)
            self.assertEqual(viewer.status_code, 200)
            self.assertEqual(viewer.json(), payload["viewer"])
            self.assertTrue(network_viewer.await_count >= 1)

            logout = client.post("/api/v1/linear/logout", headers=headers)
            self.assertEqual(logout.status_code, 200)
            self.assertEqual(logout.json(), {"success": True})
            self.assertNotIn(payload["token"], logout.text)
            after = client.get("/api/v1/linear/viewer", headers=headers)
            self.assertEqual(after.status_code, 401)
            self.assertEqual(after.json(), {"detail": "Authentication required."})

    def test_invalid_or_missing_session_tokens_return_401(self) -> None:
        with TestClient(app) as client:
            for headers in (
                {},
                {SESSION_HEADER: ""},
                {SESSION_HEADER: "not-a-real-token"},
                {SESSION_HEADER: "x" * 600},
            ):
                with self.subTest(headers=headers):
                    response = client.get("/api/v1/linear/issues", headers=headers)
                    self.assertEqual(response.status_code, 401)
                    self.assertEqual(
                        response.json(), {"detail": "Authentication required."}
                    )
            logout = client.post(
                "/api/v1/linear/logout",
                headers={SESSION_HEADER: "not-a-real-token"},
            )
            self.assertEqual(logout.status_code, 401)

    def test_workspace_reconfiguration_invalidates_existing_session(self) -> None:
        with TestClient(app) as client:
            login = client.post(
                "/api/v1/linear/register",
                json={
                    **self.credentials,
                    "api_key": "lin_api_personal_secret_for_test",
                },
            )
            token = login.json()["token"]
            headers = {SESSION_HEADER: token}
            self.settings.linear_workspace_id = "other-workspace"
            response = client.get("/api/v1/linear/viewer", headers=headers)
            self.assertEqual(response.status_code, 401)
            self.assertIsNone(self.store.resolve(token))

    def test_upstream_revoked_key_returns_401_for_operation(self) -> None:
        with TestClient(app) as client:
            login = client.post(
                "/api/v1/linear/register",
                json={
                    **self.credentials,
                    "api_key": "lin_api_personal_secret_for_test",
                },
            )
            token = login.json()["token"]
            headers = {SESSION_HEADER: token}
            revoked = AsyncMock(side_effect=LinearHTTPError(401))
            with patch("app.linear.LinearWriteClient.current_user", new=revoked):
                response = client.get("/api/v1/linear/viewer", headers=headers)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(
                response.json(),
                {"detail": "Linear authentication failed or access was denied."},
            )
            self.assertNotIn(token, response.text)

    def test_login_upstream_failures_do_not_echo_key_or_create_session(self) -> None:
        cases = [
            (LinearHTTPError(401), 401, "Invalid Linear API key."),
            (
                LinearWorkspaceMismatchError("SECRET-WORKSPACE"),
                403,
                "Linear workspace validation failed.",
            ),
            (
                LinearTransportError("SECRET-TRANSPORT"),
                504,
                "Linear API is unreachable.",
            ),
        ]
        for error, status_code, detail in cases:
            with self.subTest(error=type(error).__name__):
                self.store.clear()
                self.login_mock.reset_mock(side_effect=True)
                self.login_mock.side_effect = error
                api_key = "lin_api_never_echo_this"
                with TestClient(app) as client:
                    response = client.post(
                        "/api/v1/linear/register",
                        json={**self.credentials, "api_key": api_key},
                    )
                self.assertEqual(response.status_code, status_code)
                self.assertEqual(response.json(), {"detail": detail})
                self.assertNotIn(api_key, response.text)
                self.assertNotIn("SECRET", response.text)

    def test_login_validation_never_echoes_the_key(self) -> None:
        secret = "lin_api_validation_secret"
        bodies = [
            {"api_key": {"secret": secret}},
            {"api_key": secret, "extra": "unexpected"},
            {"api_key": [secret]},
            {},
        ]
        with TestClient(app) as client:
            for body in bodies:
                with self.subTest(body=body):
                    response = client.post("/api/v1/linear/login", json=body)
                    self.assertEqual(response.status_code, 422)
                    self.assertEqual(
                        response.json(), {"detail": "Invalid login request."}
                    )
                    self.assertNotIn(secret, response.text)
                    self.assertNotIn("api_key", response.text)
        self.login_mock.assert_not_awaited()

    def test_login_requires_configured_workspace(self) -> None:
        self.settings.linear_workspace_id = None
        with TestClient(app) as client:
            response = client.post(
                "/api/v1/linear/register",
                json={
                    **self.credentials,
                    "api_key": "lin_api_personal_secret_for_test",
                },
            )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"detail": "Linear is not configured."})
        self.login_mock.assert_not_awaited()

    def test_login_malformed_json_does_not_echo_key(self) -> None:
        with TestClient(app) as client:
            response = client.post(
                "/api/v1/linear/login",
                content=b'{"api_key": "lin_api_malformed_secret"',
                headers={"content-type": "application/json"},
            )
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json(), {"detail": "Invalid login request."})
        self.assertNotIn("lin_api_malformed_secret", response.text)

    def test_there_is_no_server_side_default_key_setting(self) -> None:
        from app.settings import Settings

        self.assertFalse(hasattr(Settings(), "linear_api_key"))
