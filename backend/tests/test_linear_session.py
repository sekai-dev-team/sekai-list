import sqlite3
from contextlib import closing
from dataclasses import FrozenInstanceError
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from app.linear import Viewer
from app.linear_session import AttemptsExceeded, LinearSessionStore


class LinearSessionStoreTest(TestCase):
    def setUp(self) -> None:
        self.now = 1000.0
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "source.db"
        self.key = Path(tmp.name) / "test.key"
        self.store = LinearSessionStore(
            self.db,
            self.key,
            clock=lambda: self.now,
            ttl_seconds=60,
            max_sessions=2,
        )
        self.viewer = Viewer("user-1", "Ada", "ada@example.test", "workspace-1")

    def issue(self, **kwargs):
        if hasattr(self, "previous"):
            return self.store.create(username="ada", previous=self.previous, **kwargs)
        result = self.store.create(username="ada", password="long-password", **kwargs)
        self.previous = self.store.verify("ada", "long-password", "workspace-1")
        return result

    def test_login_throttling(self):
        for _ in range(10):
            self.store.check_rate("ada")
        with self.assertRaises(AttemptsExceeded):
            self.store.check_rate("ada")
        self.store.check_rate("other")
        self.now += 61
        self.store.check_rate("ada")

    def test_isolated_backup_restore(self):
        token, _ = self.store.create(
            username="ada",
            password="long-password",
            api_key="lin_api_private",
            viewer=self.viewer,
        )
        copy = self.db.with_name("restored.db")
        with (
            closing(sqlite3.connect(self.db)) as src,
            closing(sqlite3.connect(copy)) as dst,
        ):
            src.backup(dst)
        src.close()
        dst.close()
        restored = LinearSessionStore(copy, self.key, clock=lambda: self.now)
        self.assertEqual(restored.resolve(token).api_key, "lin_api_private")
        self.assertEqual(
            restored.login_key(restored.verify("ada", "long-password", "workspace-1")),
            "lin_api_private",
        )
        restored.clear()
        self.assertIsNotNone(self.store.resolve(token))
        with self.assertRaises(FileNotFoundError):
            LinearSessionStore(copy, self.key.with_name("missing.key"))

    def test_session_resolves_until_absolute_ttl_then_expires(self) -> None:
        token, expires_in = self.issue(
            api_key="lin_api_test",
            viewer=self.viewer,
        )
        self.assertEqual(expires_in, 60)
        self.assertIsNotNone(self.store.resolve(token))

        self.now += 59.9
        self.assertIsNotNone(self.store.resolve(token))
        self.now += 0.2
        self.assertIsNone(self.store.resolve(token))

    def test_logout_revocation_is_immediate_and_idempotent(self) -> None:
        token, _ = self.issue(
            api_key="lin_api_test",
            viewer=self.viewer,
        )
        self.assertTrue(self.store.revoke(token))
        self.assertIsNone(self.store.resolve(token))
        self.assertFalse(self.store.revoke(token))

    def test_store_does_not_keep_the_raw_bearer_token(self) -> None:
        token, _ = self.issue(
            api_key="lin_api_test",
            viewer=self.viewer,
        )
        raw = self.db.read_bytes()
        for secret in (token, "lin_api_test", "long-password"):
            self.assertNotIn(secret.encode(), raw)
        session = self.store.resolve(token)
        self.assertNotIn(token, repr(session))
        self.assertNotIn("lin_api_test", repr(session))

    def test_session_limit_evicts_oldest_and_clear_drops_all(self) -> None:
        first, _ = self.issue(
            api_key="lin_api_1",
            viewer=self.viewer,
        )
        second, _ = self.issue(
            api_key="lin_api_2",
            viewer=self.viewer,
        )
        third, _ = self.issue(
            api_key="lin_api_3",
            viewer=self.viewer,
        )
        self.assertIsNone(self.store.resolve(first))
        self.assertIsNotNone(self.store.resolve(second))
        self.assertIsNotNone(self.store.resolve(third))
        self.store.clear()
        self.assertIsNone(self.store.resolve(third))

    def test_expired_sessions_are_purged_before_new_ones_are_added(self) -> None:
        first, _ = self.issue(
            api_key="lin_api_1",
            viewer=self.viewer,
        )
        self.now += 61
        second, _ = self.issue(
            api_key="lin_api_2",
            viewer=self.viewer,
        )
        self.assertIsNone(self.store.resolve(first))
        self.assertIsNotNone(self.store.resolve(second))

    def test_invalid_ttls_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            self.issue(
                api_key="lin_api_1",
                viewer=self.viewer,
                ttl_seconds=0,
            )
        with self.assertRaises(ValueError):
            LinearSessionStore(self.db, self.key, ttl_seconds=0)

    def test_sessions_are_frozen(self) -> None:
        token, _ = self.issue(
            api_key="lin_api_1",
            viewer=self.viewer,
        )
        session = self.store.resolve(token)
        assert session is not None
        with self.assertRaises(FrozenInstanceError):
            session.workspace_id = "workspace-2"  # type: ignore[misc]
