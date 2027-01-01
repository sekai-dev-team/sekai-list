from typing import Any
from unittest import TestCase

from fastapi.testclient import TestClient

from app.dispatch_api import SIMULATION_NOTICE
from app.main import app

PREVIEW_PATH = "/api/v1/dispatch/preview"


def make_payload() -> dict[str, Any]:
    return {
        "simulated": True,
        "snapshot": {
            "workspace": "workspace-1",
            "team": "team-1",
            "issue": "issue-1",
            "revision": "revision-1",
            "assignee": None,
            "assignable": ["agent-1", "agent-2"],
            "closed": False,
        },
        "proposal": {
            "workspace": "workspace-1",
            "team": "team-1",
            "issue": "issue-1",
            "revision": "revision-1",
            "candidate": "agent-1",
        },
    }


class DispatchPreviewTest(TestCase):
    def post(self, payload: dict[str, Any]):
        with TestClient(app) as client:
            return client.post(PREVIEW_PATH, json=payload)

    def test_returns_advisory_simulation_result(self) -> None:
        response = self.post(make_payload())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "decision": "assign",
                "simulated": True,
                "input_trusted": False,
                "side_effects": False,
                "writes_performed": False,
                "advisory": True,
                "notice": SIMULATION_NOTICE,
            },
        )

    def test_reports_every_policy_decision(self) -> None:
        cases: list[tuple[str, dict[str, Any]]] = []

        payload = make_payload()
        payload["proposal"]["workspace"] = "workspace-2"
        cases.append(("wrong_scope", payload))

        payload = make_payload()
        payload["snapshot"]["closed"] = True
        cases.append(("closed", payload))

        payload = make_payload()
        payload["snapshot"]["assignee"] = "human-1"
        cases.append(("claimed", payload))

        payload = make_payload()
        payload["proposal"]["revision"] = "revision-2"
        cases.append(("stale", payload))

        payload = make_payload()
        payload["proposal"]["candidate"] = "human-9"
        cases.append(("ineligible", payload))

        for expected, payload in cases:
            with self.subTest(decision=expected):
                response = self.post(payload)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["decision"], expected)

    def test_rejects_missing_or_false_simulation_marker(self) -> None:
        variants = {
            "missing": lambda payload: payload.pop("simulated"),
            "false": lambda payload: payload.__setitem__("simulated", False),
            "one": lambda payload: payload.__setitem__("simulated", 1),
            "string": lambda payload: payload.__setitem__("simulated", "true"),
        }
        for name, mutate in variants.items():
            with self.subTest(variant=name):
                payload = make_payload()
                mutate(payload)
                response = self.post(payload)
                self.assertEqual(response.status_code, 422)

    def test_rejects_extra_and_missing_fields(self) -> None:
        variants = {
            "extra top-level": lambda p: p.__setitem__(
                "endpoint", "https://example.test"
            ),
            "extra snapshot": lambda p: p["snapshot"].__setitem__("unexpected", True),
            "extra proposal": lambda p: p["proposal"].__setitem__("unexpected", True),
            "missing snapshot": lambda p: p.pop("snapshot"),
            "missing proposal": lambda p: p.pop("proposal"),
            "missing closed": lambda p: p["snapshot"].pop("closed"),
            "missing assignee": lambda p: p["snapshot"].pop("assignee"),
            "missing assignable": lambda p: p["snapshot"].pop("assignable"),
            "missing revision": lambda p: p["proposal"].pop("revision"),
        }
        for name, mutate in variants.items():
            with self.subTest(variant=name):
                payload = make_payload()
                mutate(payload)
                self.assertEqual(self.post(payload).status_code, 422)

    def test_rejects_invalid_types_and_values(self) -> None:
        variants = {
            "workspace int": lambda p: p["snapshot"].__setitem__("workspace", 1),
            "closed string": lambda p: p["snapshot"].__setitem__("closed", "false"),
            "assignee int": lambda p: p["snapshot"].__setitem__("assignee", 1),
            "assignable string": lambda p: p["snapshot"].__setitem__(
                "assignable", "agent-1"
            ),
            "assignable int entry": lambda p: p["snapshot"]["assignable"].append(1),
            "empty workspace": lambda p: p["snapshot"].__setitem__("workspace", ""),
            "whitespace workspace": lambda p: p["snapshot"].__setitem__(
                "workspace", " workspace-1"
            ),
            "control workspace": lambda p: p["snapshot"].__setitem__(
                "workspace", "work\nspace"
            ),
            "c1 control workspace": lambda p: p["snapshot"].__setitem__(
                "workspace", "work\x85space"
            ),
            "oversized workspace": lambda p: p["snapshot"].__setitem__(
                "workspace", "x" * 129
            ),
            "duplicate assignable": lambda p: p["snapshot"].__setitem__(
                "assignable", ["agent-1", "agent-1"]
            ),
            "excessive assignable": lambda p: p["snapshot"].__setitem__(
                "assignable", [f"agent-{index}" for index in range(501)]
            ),
            "empty candidate": lambda p: p["proposal"].__setitem__("candidate", ""),
            "control candidate": lambda p: p["proposal"].__setitem__(
                "candidate", "agent\x00"
            ),
            "oversized revision": lambda p: p["proposal"].__setitem__(
                "revision", "r" * 129
            ),
        }
        for name, mutate in variants.items():
            with self.subTest(variant=name):
                payload = make_payload()
                mutate(payload)
                response = self.post(payload)
                self.assertEqual(response.status_code, 422)

    def test_rejects_non_json_or_array_body(self) -> None:
        with TestClient(app) as client:
            non_json = client.post(
                PREVIEW_PATH,
                content=b"not json",
                headers={"content-type": "application/json"},
            )
            array = client.post(PREVIEW_PATH, json=[])
        self.assertEqual(non_json.status_code, 422)
        self.assertEqual(array.status_code, 422)

    def test_only_preview_method_is_available(self) -> None:
        with TestClient(app) as client:
            self.assertEqual(client.get(PREVIEW_PATH).status_code, 405)

    def test_exposes_only_expected_routes(self) -> None:
        linear = "/api/v1/linear"
        expected = {
            "/healthz",
            PREVIEW_PATH,
            "/api/v1/agent/chat",
            "/api/v1/agent/sessions",
            "/api/v1/agent/sessions/{session_id}",
            "/api/v1/agent/sessions/{session_id}/messages",
            "/api/v1/agent/sessions/{session_id}/stream",
            f"{linear}/status",
            f"{linear}/go/activity",
            f"{linear}/go/events",
            f"{linear}/go/projects/{{project}}",
            f"{linear}/login",
            f"{linear}/register",
            f"{linear}/rebind",
            f"{linear}/logout",
            f"{linear}/viewer",
            f"{linear}/teams",
            f"{linear}/teams/{{team_id}}/states",
            f"{linear}/labels",
            f"{linear}/labels/{{label_id}}",
            f"{linear}/labels/{{label_id}}/archive",
            f"{linear}/projects",
            f"{linear}/users",
            f"{linear}/issues",
            f"{linear}/issues/{{issue_id}}",
            f"{linear}/issues/{{issue_id}}/dependencies",
            f"{linear}/issues/{{issue_id}}/comments",
        }
        with TestClient(app) as client:
            schema = client.get("/openapi.json").json()
            self.assertEqual(set(schema["paths"]), expected)
            for path in (
                "/graphql",
                "/api/v1/graphql",
                "/api/v1/linear/graphql",
                "/linear/issues",
            ):
                with self.subTest(path=path):
                    self.assertEqual(client.post(path, json={}).status_code, 404)
                    self.assertEqual(client.get(path).status_code, 404)
