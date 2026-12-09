"""Start the local workbench: python scripts/serve_web.py [--port 8765]."""

import argparse
from http.client import HTTPConnection, HTTPException
from pathlib import Path
import sys
import webbrowser

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

def workbench_running(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        return response.status == 200 and b"<title>DTI Lab " in response.read(1024)
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def open_workbench(port):
    url = f"http://127.0.0.1:{port}/static/workbench.html"
    print(f"DTI workbench: {url}", flush=True)
    webbrowser.open(url)


class BrowserServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets)
        if self.started:
            open_workbench(self.config.port)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open-browser", action="store_true", help="Open the workbench in the default browser.")
    args = parser.parse_args()
    if args.open_browser:
        if not 1 <= args.port <= 65535:
            parser.error("Select a port between 1 and 65535 for the browser.")
        if workbench_running(args.port):
            open_workbench(args.port)
        else:
            BrowserServer(uvicorn.Config("dti_web.app:app", host="127.0.0.1", port=args.port)).run()
    else:
        uvicorn.run("dti_web.app:app", host="127.0.0.1", port=args.port, log_level="info")
