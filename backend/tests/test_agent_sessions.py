import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import SecretStr

from app import agent_api
from app.agent_api import AgentRun
from app.linear_api import get_current_session
from app.linear_session import LinearSession
from app.main import app


class AgentSessionContractTest(TestCase):
    def setUp(self) -> None:
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        agent_api._stores.clear()
        self.addCleanup(setattr, agent_api, "get_settings", agent_api.get_settings)
        agent_api.get_settings = lambda: SimpleNamespace(
            agent_db=Path(self.tmp.name) / "agent.sqlite3",
            agent_base_url="http://gateway.test/v1",
            agent_api_key=SecretStr("key"),
            agent_model="test-model",
            agent_timeout_seconds=1,
            agent_max_steps=2,
        )
        self.alice = LinearSession(
            "linear-key", "workspace", "viewer-a", "alice", 9999999999
        )
        self.bob = LinearSession(
            "linear-key", "workspace", "viewer-b", "bob", 9999999999
        )
        app.dependency_overrides[get_current_session] = lambda: self.alice
        self.addCleanup(app.dependency_overrides.clear)

    def test_sessions_are_account_isolated_and_archivable(self) -> None:
        with TestClient(app) as client:
            created = client.post("/api/v1/agent/sessions", json={})
            self.assertEqual(created.status_code, 201)
            sid = created.json()["id"]
            self.assertEqual(len(client.get("/api/v1/agent/sessions").json()), 1)
            app.dependency_overrides[get_current_session] = lambda: self.bob
            self.assertEqual(
                client.get(f"/api/v1/agent/sessions/{sid}").status_code, 404
            )
            app.dependency_overrides[get_current_session] = lambda: self.alice
            self.assertEqual(
                client.delete(f"/api/v1/agent/sessions/{sid}").status_code, 204
            )
            self.assertEqual(
                client.get(f"/api/v1/agent/sessions/{sid}").status_code, 404
            )

    def test_sse_run_replays_after_last_event_id(self) -> None:
        async def fake_run(payload, sid, session, run):
            await run.publish({"type": "delta", "text": "你好"})
            await run.publish({"type": "done", "reply": "你好", "changed": False})
            await run.publish({"type": "close"})
            run.done = True

        with patch.object(agent_api, "_run_stream", side_effect=fake_run) as execute:
            with TestClient(app) as client:
                sid = client.post("/api/v1/agent/sessions", json={}).json()["id"]
                first = client.post(
                    f"/api/v1/agent/sessions/{sid}/stream", json={"message": "hi"}
                )
                self.assertEqual(first.status_code, 200)
                self.assertIn('"text": "你好"', first.text)
                run_id = first.headers["x-agent-run-id"]
                second = client.post(
                    f"/api/v1/agent/sessions/{sid}/stream?run_id={run_id}",
                    headers={"Last-Event-ID": "1"},
                    json={"message": "ignored on resume"},
                )
                self.assertEqual(second.status_code, 200)
                execute.assert_awaited_once()
                app.dependency_overrides[get_current_session] = lambda: self.bob
                denied = client.post(
                    f"/api/v1/agent/sessions/{sid}/stream?run_id={run_id}",
                    json={"message": "resume"},
                )
                self.assertEqual(denied.status_code, 404)
                execute.assert_awaited_once()
                self.assertNotIn('"text": "你好"', second.text)
                self.assertIn('"type": "done"', second.text)


class AgentRunTest(TestCase):
    def test_events_have_monotonic_ids(self) -> None:
        async def run() -> None:
            item = AgentRun("run", "owner", "session")
            await item.publish({"type": "delta", "text": "a"})
            await item.publish({"type": "close"})
            self.assertEqual([event["id"] for event in item.events], [1, 2])

        asyncio.run(run())
