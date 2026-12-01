import collections
import json
import statistics
import subprocess
import sys
import time
import urllib.request

stage, mode, *paths = sys.argv[1:]
origin = "http://127.0.0.1:18765"
proxy = "http://127.0.0.1:18766"

redis_process = subprocess.Popen(
    ["docker", "compose", "exec", "-T", "redis", "redis-cli", "--raw"],
    text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
)

def redis(*args):
    marker = "__BENCH_END__"
    redis_process.stdin.write(" ".join(args) + "\nECHO " + marker + "\n")
    redis_process.stdin.flush()
    rows = []
    for line in redis_process.stdout:
        if line.rstrip() == marker:
            return "".join(rows)
        rows.append(line)
    raise RuntimeError("Redis command session closed")

def commandstats():
    return {
        row.split(":")[0].removeprefix("cmdstat_"): int(row.split("calls=")[1].split(",")[0])
        for row in redis("INFO", "commandstats").splitlines()
        if row.startswith("cmdstat_")
    }

def request(url):
    start = time.perf_counter()
    with urllib.request.urlopen(url, timeout=45) as response:
        body = response.read()
        timing = (time.perf_counter() - start) * 1000
        assert response.url == url, (url, response.url)
        metrics = json.loads(response.headers.get("X-Bench", "null"))
        cache = response.headers.get("X-Page-Cache")
        if cache == "MISS":
            metrics = json.loads(response.headers.get("X-Origin-Metrics", "null"))
    assert b"Product overview" in body or "产品介绍".encode() in body, url
    assert (b"elementor-widget-text-editor" in body) == ("elementor" in url), url
    if "/zh/" in url:
        assert "产品介绍".encode() in body, url
    return dict(metrics=metrics, page_cache=cache, http_ms=round(timing, 3), bytes=len(body))

for path in paths:
    base = proxy if mode == "page" else origin
    url = base + path
    rows = []
    if mode != "page":
        request(url)
    repetitions = 5 if stage == "polylang" and mode != "page" else 8
    for i in range(repetitions):
        if mode == "redis-cold":
            redis("FLUSHDB")
        before = commandstats()
        row = request(url)
        after = commandstats()
        row["redis"] = {
            key: count - before.get(key, 0)
            for key, count in after.items()
            if key not in {"info", "flushdb", "echo"} and count != before.get(key, 0)
        }
        if mode != "page":
            assert row["metrics"] and row["metrics"]["post"], row
        else:
            assert row["page_cache"] == ("MISS" if i == 0 else "HIT"), row
        rows.append(row)
    print(json.dumps(dict(stage=stage, mode=mode, path=path, rows=rows)), flush=True)

redis_process.stdin.close()
redis_process.wait(timeout=5)
