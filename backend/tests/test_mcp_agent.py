import asyncio
import json
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import httpx2
from fastapi.testclient import TestClient

from app import agent_api, linear_mcp
from app.linear_session import LinearSession
from app.main import app


class AgentMcpTest(IsolatedAsyncioTestCase):
    def session(self, user):
        return LinearSession(user + "-key", "org", user, user, 9999999999)

    async def test_streamable_http(self):
        calls = []

        async def respond(request):
            body = json.loads(request.content)
            method = body["method"]
            calls.append((str(request.url), request.headers["authorization"], method))
            if "id" not in body:
                return httpx2.Response(202)
            if method == "initialize":
                result = {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "mock", "version": "1"},
                }
            elif method == "tools/list":
                second = body.get("params", {}).get("cursor") == "next"
                names = (
                    ["CreateIssue"]
                    if second
                    else ["ListTeams", "DeleteIssue", "unknown"]
                )
                result = {
                    "tools": [
                        {
                            "name": n,
                            "annotations": {"destructiveHint": n != "ListTeams"},
                            "inputSchema": {"type": "object"},
                        }
                        for n in names
                    ]
                }
                if not second:
                    result["nextCursor"] = "next"
            else:
                self.assertEqual(method, "tools/call")
                self.assertIn(body["params"]["name"], ("ListTeams", "CreateIssue"))
                result = {
                    "content": [{"type": "text", "text": "ok"}],
                    "isError": body["params"]["arguments"].get("fail", False),
                }
            return httpx2.Response(
                200, json={"jsonrpc": "2.0", "id": body["id"], "result": result}
            )

        def factory(auth):
            return httpx2.AsyncClient(
                auth=auth, transport=httpx2.MockTransport(respond)
            )

        async def run(user):
            async with linear_mcp.connect(self.session(user), 3) as client:
                queue = asyncio.Queue()
                changed = [False]
                tools = await agent_api._make_tools(client, queue, changed)
                self.assertEqual([t.name for t in tools], ["ListTeams", "CreateIssue"])
                for index, raw, ok in [
                    (0, "{}", True),
                    (1, '{"fail":true}', False),
                    (1, "{}", True),
                ]:
                    await tools[index].on_invoke_tool(None, raw)
                    self.assertEqual(queue.get_nowait()["ok"], ok)
                    self.assertEqual(changed[0], bool(index and ok))

        with patch("mcp.client.client.create_mcp_http_client", factory):
            await asyncio.gather(run("alice"), run("bob"))
        for user in ("alice", "bob"):
            self.assertEqual(
                [
                    m
                    for url, auth, m in calls
                    if url == linear_mcp.ENDPOINT and auth == f"Bearer {user}-key"
                ],
                [
                    "initialize",
                    "notifications/initialized",
                    "tools/list",
                    "tools/list",
                    "tools/call",
                    "tools/call",
                    "tools/call",
                ],
            )

    async def test_discovery_failure_closes_stream(self):
        queue = asyncio.Queue()
        with (
            patch.object(agent_api, "_agent_config", return_value={"timeout": 1}),
            patch.object(linear_mcp, "connect", side_effect=RuntimeError("secret")),
        ):
            await agent_api._run_stream(
                agent_api.AgentChatIn(message="hi"), "id", self.session("a"), queue
            )
        error = queue.get_nowait()
        self.assertEqual(error["type"], "error")
        self.assertNotIn("secret", error["detail"])
        self.assertEqual(queue.get_nowait()["type"], "close")

    def test_no_local_mcp_or_anonymous_agent(self):
        with TestClient(app) as client:
            self.assertEqual(client.post("/api/v1/mcp").status_code, 404)
            self.assertEqual(
                client.post("/api/v1/agent/chat", json={"message": "hi"}).status_code,
                401,
            )


class DiscoveryPolicyTest(IsolatedAsyncioTestCase):
    async def test_repeated_cursor_stops(self):
        from types import SimpleNamespace as Obj
        from unittest.mock import AsyncMock

        client = Obj(
            list_tools=AsyncMock(return_value=Obj(tools=[], next_cursor="loop"))
        )
        with self.assertRaisesRegex(ValueError, "Repeated"):
            await linear_mcp.discover(client)
        self.assertEqual(client.list_tools.await_count, 2)

    async def test_unknown_and_destructive_read_hidden(self):
        from types import SimpleNamespace as Obj
        from unittest.mock import AsyncMock

        tools = [
            Obj(name="ListIssues", annotations=Obj(destructive_hint=True)),
            Obj(name="DeleteIssue"),
            Obj(name="CreateIssue"),
        ]
        client = Obj(
            list_tools=AsyncMock(return_value=Obj(tools=tools, next_cursor=None))
        )
        self.assertEqual(list(await linear_mcp.discover(client)), tools[-1:])
