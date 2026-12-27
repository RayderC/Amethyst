"""ai-host: runs commands on the server for Amethyst's Assistant, as root.

This is full control of the machine. Amethyst only calls it after the owner approves (or for reading
files), so keep it on a network that nothing but Amethyst joins, and keep this file writable by root only.

POST /run {"command": str, "stdin": str, "timeout": seconds}  ->  {"code": int, "output": str}

Needs the X-Token header. The container must be privileged with pid: host.
"""
import hmac
import json
import os
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ.get("TOKEN", "")
HOST = ["nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--",
        "env", "-i", "HOME=/root", "LANG=C.UTF-8",
        "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"]
MAX_OUTPUT = 40000


class Handler(BaseHTTPRequestHandler):
    server_version = "ai-host"

    def log_message(self, fmt, *args):
        pass

    def send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not (TOKEN and hmac.compare_digest(self.headers.get("X-Token", ""), TOKEN)):
            return self.send(401, {"error": "bad token"})
        if self.path != "/run":
            return self.send(404, {"error": "not found"})
        try:
            req = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 2_000_000)))
            command = str(req["command"])
            stdin = str(req.get("stdin", "")).encode()
            seconds = max(1, min(900, int(req.get("timeout", 120))))
        except (ValueError, KeyError, TypeError):
            return self.send(400, {"error": "bad request"})
        # The log is the record of everything the Assistant ran: docker logs ai-host
        print(time.strftime("%Y-%m-%d %H:%M:%S"), "run", json.dumps(command), flush=True)
        p = subprocess.run(HOST + ["timeout", "-k", "5", str(seconds), "bash", "-c", command],
                           input=stdin, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        out = p.stdout.decode("utf-8", "replace")
        if len(out) > MAX_OUTPUT:
            out = out[:MAX_OUTPUT // 2] + "\n…(cut)…\n" + out[-MAX_OUTPUT // 2:]
        if p.returncode == 124:
            out += "\n(stopped: took longer than %d seconds)" % seconds
        self.send(200, {"code": p.returncode, "output": out})


if __name__ == "__main__":
    if len(TOKEN) < 24:
        sys.exit("TOKEN env must be set (24+ chars)")
    ThreadingHTTPServer(("0.0.0.0", 8097), Handler).serve_forever()
