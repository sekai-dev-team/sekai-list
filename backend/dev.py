"""Local API and Vite, with no outbound Python network access."""

import os
import signal
import socket
import subprocess
import sys
from pathlib import Path

import uvicorn

root = Path(__file__).resolve().parent.parent


def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise RuntimeError("External services disabled in local preview")


def main():
    # Uvicorn replays SIGTERM after shutdown. Unwind the Vite context too.
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    os.chdir(root / ".local")
    sys.addaudithook(offline)
    from app.agent_api import AgentSessionStore
    from app.linear_session import account_store
    from app.main import app
    from app.settings import get_settings

    settings = get_settings()
    account_store(settings.account_db, settings.account_key_file)
    AgentSessionStore(settings.agent_db)
    with socket.socket() as api:
        api.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{api.getsockname()[1]}"
        print(f"API {url}", flush=True)
        with subprocess.Popen(
            ["node_modules/.bin/vite", "--host", "127.0.0.1", "--port", "0"],
            cwd=root / "frontend",
            env={**os.environ, "LOCAL_API": url},
        ) as vite:
            try:
                uvicorn.Server(uvicorn.Config(app, loop="asyncio")).run(sockets=[api])
            finally:
                vite.terminate()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
