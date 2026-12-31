"""Local controller contract. Only the signed-in controller owner can use it."""

import os
import re
import sqlite3
import subprocess
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import UUID

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict

from app.linear_session import LinearSession


class Binding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str = "none"
    source: str = ""
    branch: str = ""

    def validated(self) -> "Binding":
        if self.kind == "none":
            return Binding()
        if self.kind == "github":
            if not re.fullmatch(
                r"https://github\.com/[\w-]+/[\w-][\w.-]*", self.source, re.ASCII
            ):
                raise ValueError
        elif self.kind in ("local", "git", "directory"):
            path = Path(self.source)
            if not path.is_absolute() or not path.is_dir():
                raise ValueError
            path = path.resolve(strict=True)
            self.source = str(path)
            if not (path / ".git").exists():
                if self.kind == "git" or any(
                    (p / ".git").exists() for p in path.parents
                ):
                    raise ValueError
                return Binding(kind="directory", source=str(path))
            self.kind = "git"
        else:
            raise ValueError
        if (
            self.branch.startswith("-")
            or subprocess.run(
                ["git", "check-ref-format", "refs/heads/" + self.branch],
                timeout=3,
                capture_output=True,
            ).returncode
        ):
            raise ValueError
        if (
            self.kind == "git"
            and subprocess.run(
                [
                    "git",
                    "-C",
                    self.source,
                    "show-ref",
                    "--verify",
                    "--quiet",
                    "refs/heads/" + self.branch,
                ],
                timeout=3,
                capture_output=True,
            ).returncode
        ):
            raise ValueError
        return self


@contextmanager
def controller(session: LinearSession) -> Iterator[sqlite3.Connection]:
    try:
        path = os.getenv("GO_CONTROLLER_DB")
        if not path:
            raise HTTPException(404)
        with (
            closing(sqlite3.connect(Path(path).as_uri() + "?mode=rw", uri=True)) as db,
            db,
        ):
            if not db.execute(
                "SELECT 1 FROM controller WHERE workspace=? AND owner=?",
                (session.workspace_id, session.viewer_id),
            ).fetchone():
                raise HTTPException(403)
            yield db
    except (OSError, sqlite3.Error, subprocess.TimeoutExpired):
        raise HTTPException(503, "Controller unavailable") from None
    except ValueError:
        raise HTTPException(400, "Invalid binding") from None


def remote(socket: str, session: LinearSession, **payload: object) -> dict:
    # The private socket is forwarded over authenticated SSH. Never forward
    # the Linear key, login token, or client-supplied identity.
    try:
        with httpx.Client(
            transport=httpx.HTTPTransport(uds=socket), timeout=6
        ) as client:
            response = client.post(
                "http://controller/query",
                json=dict(
                    workspace=session.workspace_id, owner=session.viewer_id, **payload
                ),
            )
            if response.status_code in (400, 403):
                raise HTTPException(response.status_code)
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, OSError, ValueError):
        raise HTTPException(503, "Controller unavailable") from None


def binding(
    project: UUID, session: LinearSession, value: Binding | None = None
) -> Binding:
    if socket := os.getenv("GO_CONTROLLER_SOCKET"):
        return Binding.model_validate(
            remote(
                socket,
                session,
                project=str(project),
                value=value and value.model_dump(),
            )
        )
    with controller(session) as db:
        key = (session.workspace_id, str(project))
        if value is not None:
            value = value.validated()
            db.execute(
                "INSERT OR REPLACE INTO bindings VALUES(?,?,?,?,?)",
                (*key, value.kind, value.source, value.branch),
            )
            return value
        row = db.execute(
            "SELECT kind,source,branch FROM bindings WHERE workspace=? AND project=?",
            key,
        ).fetchone()
        return Binding(kind=row[0], source=row[1], branch=row[2]) if row else Binding()


def activity(session: LinearSession) -> dict[str, dict[str, object]]:
    if socket := os.getenv("GO_CONTROLLER_SOCKET"):
        return remote(socket, session)
    with controller(session) as db:
        rows = db.execute("""SELECT i,state,agent,started,ended,percent,phase,queued FROM (
                SELECT *,row_number() OVER(PARTITION BY i ORDER BY ended IS NULL DESC,
                    CASE WHEN ended IS NULL THEN rowid ELSE -rowid END) AS priority,
                    count(*) FILTER(WHERE ended IS NULL) OVER(PARTITION BY i) AS queued
                FROM jobs WHERE created IS NOT NULL
            ) WHERE priority=1""")
        return {
            i: dict(
                state=s,
                agent=a,
                started=t,
                ended=e,
                percent=p,
                phase=h,
                queued=max(0, q - 1),
            )
            for i, s, a, t, e, p, h, q in rows
        }
