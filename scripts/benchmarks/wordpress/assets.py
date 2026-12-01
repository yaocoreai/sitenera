import json
import urllib.error
import urllib.request

base = "http://127.0.0.1:18765"
for route in (
    "/wp-includes/js/jquery/jquery.min.js",
    "/wp-content/plugins/elementor/assets/css/frontend.min.css",
):
    for encoding in ("identity", "gzip"):
        req = urllib.request.Request(base + route, headers={"Accept-Encoding": encoding})
        with urllib.request.urlopen(req, timeout=25) as response:
            print(json.dumps({
                "path": route,
                "case": encoding,
                "status": response.status,
                "content_encoding": response.headers.get("Content-Encoding"),
                "body_bytes": len(response.read()),
                "cache_control": response.headers.get("Cache-Control"),
            }))
            tag = response.headers.get("ETag")
            modified = response.headers.get("Last-Modified")
        if encoding != "identity":
            continue
        conditional = {"If-None-Match": tag} if tag else {"If-Modified-Since": modified}
        try:
            result = urllib.request.urlopen(urllib.request.Request(base + route, headers=conditional), timeout=25)
        except urllib.error.HTTPError as error:
            if error.code != 304:
                raise
            result = error
        with result:
            print(json.dumps({
                "path": route, "case": "revalidate", "status": result.code,
                "body_bytes": len(result.read()),
            }))
