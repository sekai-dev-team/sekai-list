import os
import sqlite3
import subprocess
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from app.go_store import Binding, activity, binding
from app.linear_session import LinearSession


class GoTest(unittest.TestCase):
    def test_owner_and_modes(self):
        session = LinearSession("fixture", "org", "owner", "demo", 0)
        key = uuid4()
        with self.assertRaises(HTTPException):
            binding(key, session)
        with (
            TemporaryDirectory() as tmp,
            patch.dict(os.environ, GO_CONTROLLER_DB=tmp + "/db"),
        ):
            db = sqlite3.connect(tmp + "/db")
            db.executescript("""CREATE TABLE controller(workspace,owner);
            INSERT INTO controller VALUES('org','owner');
            CREATE TABLE bindings(workspace,project,kind,source,branch,PRIMARY KEY(workspace,project));
            CREATE TABLE jobs(i,state,agent,started,ended,percent,phase,created);
            INSERT INTO jobs VALUES('a','complete','demo',1,2,85,'done',1);""")
            db.close()
            self.assertEqual(activity(session)["a"]["percent"], 85)
            for other in [("other", "owner"), ("org", "viewer")]:
                with self.assertRaises(HTTPException):
                    activity(LinearSession("fixture", *other, "demo", 0))
            self.assertEqual(binding(key, session), Binding())
            value = Binding(kind="local", source=tmp, branch="dev")
            self.assertEqual(binding(key, session, value).kind, "directory")
            subprocess.run(["git", "init", "-q", "-b", "dev", tmp], check=True)
            subprocess.run(
                [
                    "git",
                    "-C",
                    tmp,
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=test@example.org",
                    "commit",
                    "-qm",
                    "fixture",
                    "--allow-empty",
                ],
                check=True,
            )
            self.assertEqual(binding(key, session, value).kind, "git")
            github = Binding(
                kind="github", source="https://github.com/demo/sample", branch="dev"
            )
            binding(key, session, github)
            self.assertEqual(binding(key, session), github)
            for bad in [
                Binding(kind="github", source="https://example.com"),
                Binding(kind="local", source="."),
                Binding(kind="bad"),
                Binding(kind="git", source=tmp, branch="../bad"),
            ]:
                with self.assertRaises(HTTPException):
                    binding(key, session, bad)
            self.assertEqual(binding(key, session, Binding()), Binding())

    def test_private_transport(self):
        import httpx

        session = LinearSession("secret", "org", "owner", "demo", 0)
        with (
            patch.dict(os.environ, GO_CONTROLLER_SOCKET="fixture"),
            patch("app.go_store.httpx.Client") as client,
        ):
            post = client.return_value.__enter__.return_value.post
            post.return_value.json.return_value = {}
            self.assertEqual(activity(session), {})
            self.assertEqual(
                post.call_args.kwargs["json"], {"workspace": "org", "owner": "owner"}
            )
            key = uuid4()
            self.assertEqual(binding(key, session, Binding()), Binding())
            self.assertEqual(post.call_args.kwargs["json"]["project"], str(key))
            post.return_value.status_code = 403
            with self.assertRaises(HTTPException) as denied:
                activity(session)
            self.assertEqual(denied.exception.status_code, 403)
            post.side_effect = httpx.ConnectError("offline")
            with self.assertRaises(HTTPException) as offline:
                activity(session)
            self.assertEqual(offline.exception.status_code, 503)


class StreamTest(unittest.IsolatedAsyncioTestCase):
    async def test_stream_rechecks_owner(self):
        from app.linear_api import activity_events

        session = LinearSession("fixture", "org", "owner", "demo", 0)

        async def lines():
            for line in ["change", "heartbeat", "change"]:
                yield line

        with (
            patch.dict(os.environ, GO_CONTROLLER_SOCKET="/fixture"),
            patch(
                "app.linear_api.get_current_session",
                side_effect=[session, session, session, HTTPException(401)],
            ),
            patch("app.linear_api.httpx.AsyncClient") as client,
        ):
            from unittest.mock import MagicMock

            client.return_value.__aenter__.return_value.stream = stream = MagicMock()
            response = stream.return_value.__aenter__.return_value
            response.aiter_lines = lines
            response.raise_for_status = MagicMock()
            result = await activity_events("fixture")
            self.assertEqual(
                [part async for part in result.body_iterator],
                ["data: refresh\n\n", ": alive\n\n"],
            )
