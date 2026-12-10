"""Start a real samvada core with a fake Reticulum engine, for the app's integration test.

What: the core's own test helper (`samvada.testing`) behind its real HTTP/WebSocket API, bound to 127.0.0.1.
Why:  the app must be tested against the documented API, not against a mock of it.
How:  `python fake_core.py <storage-dir> <token>`; prints `PORT <n>` once listening, runs until killed.
      A remote node REMOTE_NODE ("d" * 32) offers the file /file/big.bin (3 MB) for the download test.
"""
import asyncio
import sys

from aiohttp import web
from samvada.api import create_app
from samvada.nomadnet import Fetched
from samvada.testing import build_app

REMOTE_NODE = "d" * 32
BIG_FILE = bytes(range(256)) * (3 * 1024 * 4)      # 3 MB, a recognisable pattern


async def main(storage: str, token: str) -> None:
    core = build_app(storage, token=token)
    core.engine.remote_pages[(REMOTE_NODE, "/file/big.bin")] = Fetched(BIG_FILE, "big.bin")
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
