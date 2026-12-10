"""Start a real samvada core with a fake Reticulum engine, for the app's integration test.

What: the core's own test helper (`samvada.testing`) behind its real HTTP/WebSocket API, bound to 127.0.0.1.
Why:  the app must be tested against the documented API, not against a mock of it.
How:  `python fake_core.py <storage-dir> <token>`; prints `PORT <n>` once listening, runs until killed.
"""
import asyncio
import sys

from aiohttp import web
from samvada.api import create_app
from samvada.testing import build_app


async def main(storage: str, token: str) -> None:
    core = build_app(storage, token=token)
    core.host.start()
    runner = web.AppRunner(create_app(core))
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    print(f"PORT {port}", flush=True)
    await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2]))
