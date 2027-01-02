"""Loopback-only test origin. Only synthetic, active media pass the authenticated allowlist."""
import hmac, http.server, json, os, secrets, subprocess, threading, time
from pathlib import Path

folder = Path(__file__).resolve().parent
samples = folder / "samples"
report = folder / "evidence"


def run(stack, initial, overlay, hard, sup, signin):
    assert os.environ.get("GITHUB_ACTIONS") == "true"
    assert os.environ["GITHUB_REF"] == "refs/heads/test/248-renderer-lab"
    static = {
        "/": ("text/html", b'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/trial.css">'
               b'<main><video playsinline muted></video><div id="top"></div><div id="bottom"></div></main>'
               b'<script src="/hls.js"></script><script src="/trial.js" type="module"></script>'),
        "/trial.js": ("text/javascript", (folder/"bundle.js").read_bytes()),
        "/trial.css": ("text/css", (folder/"trial.css").read_bytes()),
        "/hls.js": ("text/javascript", Path("frontend/node_modules/hls.js/dist/hls.min.js").read_bytes()),
        "/font.ttf": ("font/ttf", (samples/"DejaVuSans.ttf").read_bytes()),
        "/ass-worker.js": ("text/javascript", (folder/"ass-worker.js").read_bytes()),
        "/pgs-worker.js": ("text/javascript", (folder/"node_modules/libpgs/dist/libpgs.worker.js").read_bytes()),
    }
    for kind in ("jassub-worker", "jassub-worker-modern"):
        for ext, mime in (("js","text/javascript"), ("wasm","application/wasm")):
            key = kind+"."+ext
            static["/"+key] = (mime, (folder/"node_modules/jassub/dist/wasm"/key).read_bytes())
    token = initial
    issued = time.monotonic()
    lock = threading.Lock()
    paths = {}
    for info, key in ((overlay, "sub"), (hard, "hard")):
        master = info["hlsManifestUrl"]
        status, _, body = stack.raw_request(master, token)
        assert status == 200
        paths["/"+key+"/master.m3u8"] = (info, master)
        for line in body.decode().splitlines():
            if line and not line.startswith("#"):
                paths["/"+key+"/"+line] = (info, master.removesuffix("master.m3u8")+line)
        for track in info["subtitles"]:
            expected = "/video-assets/"+info["videoAssetId"]+"/subtitles/"+str(info["vietsubRevision"])+"/"
            assert track["path"].startswith(expected) and track["path"].removeprefix(expected)==track["id"]
            paths["/signs" if track["forced"] else "/voice"] = (info,"/api/v1"+track["path"])
    assert "/signs" in paths and "/voice" in paths
    paths["/trial.sup"] = (overlay, None)
    paths["/trial.ass"] = (overlay, None)

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass

        def reply(self, code, mime="text/plain", data=b""):
            self.send_response(code)
            self.send_header("Content-Type",mime)
            self.send_header("Content-Length",str(len(data)))
            self.send_header("Cache-Control","no-store" if self.path not in static else "private, max-age=3600")
            self.send_header("Cross-Origin-Resource-Policy","same-origin")
            self.send_header("X-Content-Type-Options","nosniff")
            if self.server.isolated:
                self.send_header("Cross-Origin-Opener-Policy","same-origin")
                self.send_header("Cross-Origin-Embedder-Policy","require-corp")
            self.send_header("Content-Security-Policy",
                "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; "
                "media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' blob:")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError,ConnectionResetError):
                pass

        def do_GET(self):
            nonlocal token,issued
            if self.headers.get("Host")!=self.server.origin:
                return self.reply(403)
            path = self.path
            if path in static:
                return self.reply(200,*static[path])
            grant = self.headers.get("Cookie","")
            if not hmac.compare_digest(grant,self.server.grant):
                return self.reply(401)
            if path == "/expired":
                return self.reply(401)
            if path == "/denied":
                return self.reply(403)
            if path == "/bad-sup":
                return self.reply(200,"application/octet-stream",b"PG")
            if path not in paths:
                return self.reply(404)
            info, upstream = paths[path]
            with lock:
                if time.monotonic()-issued > 600:
                    token = signin()
                    issued = time.monotonic()
                authenticated = token
            if upstream:
                status,headers,body=stack.raw_request(upstream,authenticated)
                if status!=200 or headers.get("Cache-Control")!="no-store":
                    return self.reply(status if status!=200 else 502)
                return self.reply(status,headers.get_content_type(),body)
            status,current=stack.request("/api/v1/episodes/"+info["episodeId"]+"/playback",authenticated)
            if status!=200 or any(current[k]!=info[k] for k in (
                    "videoAssetId","activationGeneration","timelineId","vietsubRevision","vietsubMode")):
                return self.reply(403)
            if path=="/trial.sup":
                return self.reply(200,"application/octet-stream",sup)
            return self.reply(200,"text/plain; charset=utf-8",(samples/"test.ass").read_bytes())

    servers=[]
    try:
        for isolation in (False, True):
            srv=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
            srv.origin="127.0.0.1:"+str(srv.server_port)
            srv.grant="trial="+secrets.token_hex(24)
            srv.isolated=isolation
            threading.Thread(target=srv.serve_forever,daemon=True).start()
            servers.append(srv)
        payload=[{"origin":"http://"+s.origin,"auth":s.grant.split("=")[1],"isolated":s.isolated} for s in servers]
        safe={k:os.environ[k] for k in ("HOME","PATH","LANG","CI","GITHUB_SHA","LAB_CASE") if k in os.environ}
        result=subprocess.run(["node",str(folder/"measure.cjs")],input=json.dumps(payload).encode(),
                              timeout=2850,env=safe)
        if result.returncode:
            raise RuntimeError("Trial runner failed, see filtered evidence")
    finally:
        for srv in servers:
            srv.shutdown()
            srv.server_close()
