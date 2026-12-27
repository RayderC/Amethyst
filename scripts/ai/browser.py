"""ai-browser: a headless browser for Amethyst's Assistant.

POST /open {"url"}            go to a page
POST /view {"offset"}         the current page again, from a character offset
POST /click {"n"}             click numbered element n
POST /type {"n","text","submit"}
POST /back {}
POST /element {"n"}           what element n is, without touching it

Every answer for a page is {url, title, text, elements}. Needs the X-Token header.

Only public addresses can be reached: all browser traffic goes through the small proxy below, which
resolves each name itself and connects to the address it checked.
"""
import hmac
import ipaddress
import json
import os
import select
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import StreamRequestHandler, ThreadingTCPServer
from urllib.parse import urlsplit

TOKEN = os.environ.get("TOKEN", "")
PROXY_PORT = 8118


def public_socket(host, port):
    for *_, addr in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        ip = ipaddress.ip_address(addr[0].split("%")[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise OSError("private address")
        return socket.create_connection((str(ip), port), timeout=20)
    raise OSError("no address")


class Proxy(StreamRequestHandler):
    def handle(self):
        try:
            head = b""
            while b"\r\n\r\n" not in head:
                chunk = self.connection.recv(65536)
                if not chunk or len(head) > 65536:
                    return
                head += chunk
            head, rest = head.split(b"\r\n\r\n", 1)
            lines = head.split(b"\r\n")
            method, target, version = lines[0].decode("latin1").split(" ", 2)
            if method == "CONNECT":
                host, port = target.rsplit(":", 1)
                up = public_socket(host.strip("[]"), int(port))
                self.connection.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            else:
                u = urlsplit(target)
                if u.scheme != "http":
                    return
                up = public_socket(u.hostname, u.port or 80)
                path = (u.path or "/") + ("?" + u.query if u.query else "")
                # One request per connection, so a later one can't ride along to an unchecked host.
                keep = [l for l in lines[1:] if not l.lower().startswith((b"proxy-", b"connection:"))]
                up.sendall(("%s %s %s\r\n" % (method, path, version)).encode("latin1")
                           + b"\r\n".join(keep + [b"Connection: close"]) + b"\r\n\r\n")
            if rest:
                up.sendall(rest)
            pair = [self.connection, up]
            while True:
                ready = select.select(pair, [], [], 60)[0]
                if not ready:
                    break
                for s in ready:
                    data = s.recv(65536)
                    if not data:
                        return
                    (up if s is self.connection else self.connection).sendall(data)
        except (OSError, ValueError):
            try:
                self.connection.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            except OSError:
                pass


class Proxies(ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


# Numbers the visible things you can use and reads the page's text.
SNAPSHOT = """() => {
  document.querySelectorAll('[data-ai-n]').forEach(e => e.removeAttribute('data-ai-n'));
  const out = [];
  for (const e of document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=link],[onclick]')) {
    if (out.length >= 60) break;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || e.type === 'hidden') continue;
    const label = (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.value || e.title || e.name || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const tag = e.tagName.toLowerCase();
    const kind = tag === 'a' && /^https?:/.test(e.href) && !e.onclick && e.getAttribute('role') !== 'button' ? 'link'
      : ['input', 'textarea', 'select'].includes(tag) ? 'field:' + (e.type || tag) : 'button';
    if (!label && kind === 'link') continue;
    e.setAttribute('data-ai-n', out.length + 1);
    out.push({ n: out.length + 1, kind, label, href: kind === 'link' ? e.href.slice(0, 200) : undefined });
  }
  return { text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n'), elements: out };
}"""


def main():
    from playwright.sync_api import sync_playwright

    proxies = Proxies(("127.0.0.1", PROXY_PORT), Proxy)
    threading.Thread(target=proxies.serve_forever, daemon=True).start()
    pw = sync_playwright().start()
    browser = pw.chromium.launch(
        proxy={"server": "http://127.0.0.1:%d" % PROXY_PORT},
        args=["--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    )
    context = browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=False)
    context.set_default_timeout(20000)
    state = {"page": context.new_page(), "elements": []}
    context.on("page", lambda p: state.update(page=p))  # a link that opens a new tab

    def view(offset=0):
        page = state["page"]
        try:
            page.wait_for_load_state("networkidle", timeout=4000)
        except Exception:
            pass
        snap = page.evaluate(SNAPSHOT)
        state["elements"] = snap["elements"]
        return {"url": page.url, "title": page.title(), "length": len(snap["text"]),
                "text": snap["text"][offset:offset + 3500], "elements": snap["elements"]}

    def element(n):
        for e in state["elements"]:
            if e["n"] == n:
                return e
        raise ValueError("There's no element %s on this page. Look at the page again." % n)

    def act(path, req):
        page = state["page"]
        if path == "/open":
            url = str(req.get("url", ""))
            if urlsplit(url).scheme not in ("http", "https"):
                raise ValueError("Only http and https addresses can be opened.")
            r = page.goto(url, wait_until="domcontentloaded")
            if r and r.status == 403:
                raise ValueError("The page answered 403 (blocked, or on a private network).")
            return view()
        if path == "/view":
            return view(max(0, int(req.get("offset", 0))))
        if path == "/back":
            page.go_back(wait_until="domcontentloaded")
            return view()
        e = element(int(req.get("n", 0)))
        if path == "/element":
            return {**e, "url": page.url}
        target = page.locator('[data-ai-n="%d"]' % e["n"]).first
        if path == "/click":
            target.click()
        elif path == "/type":
            if e["kind"] == "field:select-one":
                target.select_option(label=str(req.get("text", "")))
            else:
                target.fill(str(req.get("text", "")))
            if req.get("submit"):
                target.press("Enter")
        else:
            raise ValueError("not found")
        page.wait_for_timeout(800)
        return view()

    class Api(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_POST(self):
            if not (TOKEN and hmac.compare_digest(self.headers.get("X-Token", ""), TOKEN)):
                code, out = 401, {"error": "bad token"}
            else:
                try:
                    req = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 100000)) or b"{}")
                    print(self.path, json.dumps(req)[:300], flush=True)
                    code, out = 200, act(self.path, req)
                except Exception as err:  # a failed page load must not stop the server
                    code, out = 400, {"error": str(err).split("\n")[0][:300]}
            body = json.dumps(out).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    # Single-threaded on purpose: the browser belongs to this thread.
    HTTPServer(("0.0.0.0", 8098), Api).serve_forever()


if __name__ == "__main__":
    if len(TOKEN) < 24:
        sys.exit("TOKEN env must be set (24+ chars)")
    main()
