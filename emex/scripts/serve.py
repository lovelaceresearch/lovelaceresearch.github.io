#!/usr/bin/env python3
"""Local preview with the same addresses as the site: / serves the main page (home), /space, /space/about and
/space/<project slug> serve emex, /tools/<name> serves that tool, the old emex addresses (/emex, /about, /<project slug>)
go to their place under /space, and everything else comes straight from web/public.

    python3 emex/scripts/serve.py [port]      (the PORT environment variable, when set, wins)
    THROTTLE_KBPS=400 LATENCY_MS=150 python3 emex/scripts/serve.py 8770    a slow connection, for trying how loading looks
"""
import json
import os
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB = Path(__file__).resolve().parents[2] / 'web'
KBPS = float(os.environ.get('THROTTLE_KBPS') or 0); LATENCY = float(os.environ.get('LATENCY_MS') or 0) / 1000
TOOLS = ('/tools/avif', '/tools/gradient', '/tools/frame', '/tools/opening', '/tools/render')
_SLUGS_CACHE = [0, set()]


def get_slugs():
    p = WEB / 'emex-slugs.json'
    mt = p.stat().st_mtime_ns
    if mt != _SLUGS_CACHE[0]:
        _SLUGS_CACHE[0], _SLUGS_CACHE[1] = mt, set(json.loads(p.read_text()))
    return _SLUGS_CACHE[1]


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.wasm': 'application/wasm'}

    def send_head(self):
        path = self.path.split('?')[0].split('#')[0].rstrip('/') or '/'
        moved = '/space' if path == '/emex' else '/space' + path if path == '/about' or path[1:] in get_slugs() else None
        if moved:
            self.send_response(307)
            self.send_header('Location', moved)
            self.end_headers()
            return None
        if path == '/':
            self.path = '/home/index.html'
        elif path in ('/space', '/space/about') or (path.startswith('/space/') and path[7:] in get_slugs()):
            self.path = '/emex/index.html'
        elif path in TOOLS:
            self.path = path + '/index.html'
        return super().send_head()

    def copyfile(self, source, outputfile):
        if not KBPS: return super().copyfile(source, outputfile)
        time.sleep(LATENCY)
        while chunk := source.read(16384):
            outputfile.write(chunk); time.sleep(len(chunk) / 1024 / KBPS)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')   # a rebuilt page shows on a plain reload
        path = getattr(self, 'path', '').split('?')[0]
        if path in ('/tools/avif', '/tools/gradient/index.html') or path.startswith('/tools/avif/'):   # as in web/next.config.ts: lets the encoder use several cores
            self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
            self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()


port = int(os.environ.get('PORT') or (sys.argv[1] if len(sys.argv) > 1 else 8766))
ThreadingHTTPServer(('127.0.0.1', port), partial(Handler, directory=str(WEB / 'public'))).serve_forever()
