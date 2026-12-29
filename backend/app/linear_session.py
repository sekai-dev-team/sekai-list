"""Local accounts and revocable sessions. SQLite never stores raw credentials."""

from __future__ import annotations

import hashlib
import secrets
import sqlite3
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from cryptography.exceptions import InvalidKey, InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

from app.linear import Viewer

DEFAULT_SESSION_TTL_SECONDS = 90 * 86400
MAX_SESSIONS = 1000


class AccountConflict(Exception):
    pass


class InvalidCredentials(Exception):
    pass


class AttemptsExceeded(Exception):
    pass


@dataclass(frozen=True, slots=True)
class LinearSession:
    api_key: str = field(repr=False)
    workspace_id: str
    viewer_id: str
    username: str
    expires_at: float


def password_hash(password: str) -> str:
    return Argon2id(
        salt=secrets.token_bytes(16),
        length=32,
        iterations=3,
        lanes=1,
        memory_cost=65536,
    ).derive_phc_encoded(password.encode())


def _digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


class LinearSessionStore:
    def __init__(
        self,
        database: Path,
        key_file: Path,
        *,
        clock: Callable[[], float] = time.time,
        ttl_seconds: int = DEFAULT_SESSION_TTL_SECONDS,
        max_sessions: int = MAX_SESSIONS,
    ):
        if ttl_seconds <= 0 or max_sessions <= 0:
            raise ValueError("Session TTL and limit must be positive.")
        self.database = database
        self.clock = clock
        self.ttl = ttl_seconds
        self.limit = max_sessions
        self._lock = threading.Lock()
        self._attempts: deque[tuple[float, str]] = deque()
        database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Never silently generate a replacement key for an existing database.
        if not key_file.exists() and not database.exists():
            key_file.touch(mode=0o600, exist_ok=False)
            key_file.write_bytes(AESGCM.generate_key(bit_length=256))
        self._cipher = AESGCM(key_file.read_bytes())
        database.touch(mode=0o600, exist_ok=True)
        self._dummy = password_hash(secrets.token_urlsafe(32))
        with self._db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS accounts (
                    username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
                    workspace TEXT NOT NULL, viewer TEXT NOT NULL, encrypted_key BLOB NOT NULL,
                    UNIQUE(workspace, viewer)
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    digest BLOB PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username)
                    ON DELETE CASCADE, expires REAL NOT NULL
                );
            """)

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.database)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            yield db

    def check_rate(self, username: str) -> None:
        now = self.clock()
        with self._lock:
            while self._attempts and self._attempts[0][0] <= now - 60:
                self._attempts.popleft()
            if (
                len(self._attempts) >= 50
                or sum(u == username for _, u in self._attempts) >= 10
            ):
                raise AttemptsExceeded
            self._attempts.append((now, username))

    @staticmethod
    def _identity(username: str, workspace: str, viewer: str) -> bytes:
        return f"{username}\0{workspace}\0{viewer}".encode()

    def _encrypt(self, username: str, viewer: Viewer, key: str) -> bytes:
        nonce = secrets.token_bytes(12)
        aad = self._identity(username, viewer.workspace_id, viewer.id)
        return nonce + self._cipher.encrypt(nonce, key.encode(), aad)

    def _decrypt(self, row: sqlite3.Row) -> str:
        blob = row["encrypted_key"]
        aad = self._identity(row["username"], row["workspace"], row["viewer"])
        try:
            return self._cipher.decrypt(blob[:12], blob[12:], aad).decode()
        except InvalidTag:
            raise InvalidCredentials from None

    def verify(self, username: str, password: str, workspace: str) -> sqlite3.Row:
        with self._db() as db:
            row = db.execute(
                "SELECT * FROM accounts WHERE username=? AND workspace=?",
                (username, workspace),
            ).fetchone()
        try:
            Argon2id.verify_phc_encoded(
                password.encode(), row["password_hash"] if row else self._dummy
            )
        except InvalidKey:
            raise InvalidCredentials from None
        if not row:
            raise InvalidCredentials
        return row

    def login_key(self, row: sqlite3.Row) -> str:
        return self._decrypt(row)

    def create(
        self,
        *,
        username: str,
        viewer: Viewer,
        api_key: str,
        password: str | None = None,
        previous: sqlite3.Row | None = None,
        rebind: bool = False,
        ttl_seconds: int | None = None,
    ) -> tuple[str, int]:
        """Register or recheck the verified binding, then issue a session atomically."""
        ttl = self.ttl if ttl_seconds is None else ttl_seconds
        if ttl <= 0:
            raise ValueError("Session TTL must be positive.")
        encoded = password_hash(password) if password is not None else None
        token = secrets.token_urlsafe(32)
        now = self.clock()
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            if encoded is not None:
                try:
                    db.execute(
                        "INSERT INTO accounts VALUES (?,?,?,?,?)",
                        (
                            username,
                            encoded,
                            viewer.workspace_id,
                            viewer.id,
                            self._encrypt(username, viewer, api_key),
                        ),
                    )
                except sqlite3.IntegrityError:
                    raise AccountConflict from None
            else:
                current = db.execute(
                    "SELECT * FROM accounts WHERE username=?", (username,)
                ).fetchone()
                if (
                    not current
                    or current != previous
                    or current["viewer"] != viewer.id
                    or current["workspace"] != viewer.workspace_id
                ):
                    raise AccountConflict
                if rebind:
                    db.execute(
                        "UPDATE accounts SET encrypted_key=? WHERE username=?",
                        (self._encrypt(username, viewer, api_key), username),
                    )
                    db.execute("DELETE FROM sessions WHERE username=?", (username,))
            db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
            db.execute(
                "INSERT INTO sessions VALUES (?,?,?)",
                (_digest(token), username, now + ttl),
            )
            db.execute(
                "DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions "
                "ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
                (self.limit,),
            )
        return token, ttl

    def resolve(self, token: str | None) -> LinearSession | None:
        if not token or len(token) > 512:
            return None
        with self._db() as db:
            row = db.execute(
                "SELECT accounts.*, expires FROM sessions JOIN accounts USING(username) "
                "WHERE digest=? AND expires>?",
                (_digest(token), self.clock()),
            ).fetchone()
        if not row:
            return None
        try:
            return LinearSession(
                self._decrypt(row),
                row["workspace"],
                row["viewer"],
                row["username"],
                row["expires"],
            )
        except InvalidCredentials:
            return None

    def revoke(self, token: str) -> bool:
        with self._db() as db:
            return bool(
                db.execute(
                    "DELETE FROM sessions WHERE digest=?", (_digest(token),)
                ).rowcount
            )

    def clear(self) -> None:
        with self._db() as db:
            db.execute("DELETE FROM sessions")


@lru_cache(maxsize=4)
def account_store(database: Path, key_file: Path) -> LinearSessionStore:
    return LinearSessionStore(database, key_file)
