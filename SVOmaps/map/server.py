#!/usr/bin/env python3
"""Serves the SVO Maps app on http://localhost and saves the paths drawn on the map pages.

Usage: python3 map/server.py [port]        (started by map/serve.sh and map\\serve.bat)

Besides the files of the project it answers POST /api/save-path?name=<file>.kmz: the request body
(a KMZ file made by the "Create Path" button) is written into the "path" folder of the project.
Existing files are never overwritten: a number is added to the name instead.
It also answers POST /api/upload?name=<file>.kmz: a KMZ file opened in the app is copied into the
"upload" folder of the project (same rules).
"""
import http.server
import json
import os
import re
import sys
import urllib.parse

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH_DIR = os.path.join(PROJECT_ROOT, "path")
UPLOAD_DIR = os.path.join(PROJECT_ROOT, "upload")
TARGET_DIRS = {"/api/save-path": ("path", PATH_DIR), "/api/upload": ("upload", UPLOAD_DIR)}
MAX_SIZE = 50 * 1024 * 1024


def safe_file_name(name):
    base = os.path.basename(name or "").strip()
    base = re.sub(r"\.kmz$", "", base, flags=re.IGNORECASE)
    base = re.sub(r"[^\w\-. ]+", "_", base).lstrip(". ")[:80]
    return (base or "path") + ".kmz"


def unique_path(file_name, directory=PATH_DIR):
    stem = file_name[:-4]
    candidate, n = file_name, 1
    while os.path.exists(os.path.join(directory, candidate)):
        n += 1
        candidate = f"{stem}_{n}.kmz"
    return os.path.join(directory, candidate)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PROJECT_ROOT, **kwargs)

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def same_origin(self):
        """Only the app itself may save: refuse requests sent by other web sites."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = urllib.parse.urlparse(origin)
        return host.hostname in ("localhost", "127.0.0.1") and host.port == self.server.server_address[1]

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        if url.path not in TARGET_DIRS:
            self.send_json(404, {"error": "unknown address"})
            return
        folder_name, folder = TARGET_DIRS[url.path]
        if not self.same_origin():
            self.send_json(403, {"error": "request refused"})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if not 0 < length <= MAX_SIZE:
            self.send_json(400, {"error": "missing or too large file"})
            return
        data = self.rfile.read(length)
        if not data.startswith(b"PK"):
            self.send_json(400, {"error": "the file is not a KMZ"})
            return

        name = urllib.parse.parse_qs(url.query).get("name", [""])[0]
        try:
            os.makedirs(folder, exist_ok=True)
            target = unique_path(safe_file_name(name), folder)
            with open(target, "xb") as f:
                f.write(data)
        except OSError as err:
            self.send_json(500, {"error": str(err)})
            return
        saved = folder_name + "/" + os.path.basename(target)
        print(f"Saved {saved}", flush=True)
        self.send_json(200, {"path": saved})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Serving {PROJECT_ROOT}")
    print(f"Open http://localhost:{port}/ in your browser (Ctrl+C to stop).")
    print(f"Paths made with \"Create Path\" are saved in {PATH_DIR}")
    print(f"KMZ files opened in the app are copied into {UPLOAD_DIR}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
