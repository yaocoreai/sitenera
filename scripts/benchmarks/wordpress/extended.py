import gzip
import json
import re
import subprocess
import sys
import time
import urllib.request

label, *routes = sys.argv[1:]
redis = subprocess.Popen(
    ["docker", "compose", "exec", "-T", "redis", "redis-cli", "--raw"],
    text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
)

def snapshot():
    redis.stdin.write("INFO all\nECHO __END__\n")
    redis.stdin.flush()
    stats = {}
    for line in redis.stdout:
        line = line.strip()
        if line == "__END__":
            return stats
        if ":" in line:
            key, value = line.split(":", 1)
            if value.isdigit():
                stats[key] = int(value)
            elif key.startswith("cmdstat_"):
                stats[key] = int(re.search(r"calls=(\d+)", value)[1])
            elif key == "db0":
                stats["keys"] = int(re.search(r"keys=(\d+)", value)[1])
    raise RuntimeError("Redis session closed")

def request(route, encoding):
    target = f"http://127.0.0.1:18765{route}"
    req = urllib.request.Request(target, headers={"Accept-Encoding": encoding})
    begin = time.perf_counter()
    with urllib.request.urlopen(req, timeout=40) as response:
        assert response.url == target
        data = response.read()
        packed = response.headers.get("Content-Encoding")
        body = gzip.decompress(data) if packed == "gzip" else data
        assert b"Product overview" in body or "产品介绍".encode() in body
        expected = re.search(r"bench_items=(\d+)", route)
        if expected:
            assert ('data-bench-items="' + expected[1] + '"').encode() in body, route
        return {
            **json.loads(response.headers["X-Bench"]),
            "opcache": response.headers.get("X-Bench-OPcache"),
            "opcache_used_bytes": int(response.headers.get("X-Bench-OPcache-Bytes", "0")),
            "encoding": packed or "identity",
            "wire_body_bytes": len(data),
            "html_bytes": len(body),
            "http_ms": round((time.perf_counter() - begin) * 1000, 3),
        }

for route in routes:
    for _ in range(1 if label.startswith("query-") else 2):
        request(route, "identity")
    rows = []
    count = 3 if label.startswith(("query-", "opcache-on")) else 5
    for encoding in (["identity"] * count + (["gzip"] * count if label == "default" else [])):
        idle = snapshot()
        before = snapshot()
        row = request(route, encoding)
        after = snapshot()
        row["redis"] = {
            key.removeprefix("cmdstat_"): value - before.get(key, 0)
            for key, value in after.items()
            if key.startswith("cmdstat_") and key not in {"cmdstat_info", "cmdstat_echo"}
            and value != before.get(key, 0)
        }
        row["redis_input"] = after["total_net_input_bytes"] - 2 * before["total_net_input_bytes"] + idle["total_net_input_bytes"]
        row["redis_output"] = after["total_net_output_bytes"] - 2 * before["total_net_output_bytes"] + idle["total_net_output_bytes"]
        row["counter_overhead_removed"] = True
        row["redis_keys"] = after.get("keys", 0)
        row["redis_dataset_bytes"] = after.get("used_memory_dataset")
        rows.append(row)
    print(json.dumps({"label": label, "route": route, "rows": rows}), flush=True)
redis.stdin.close()
redis.wait(timeout=5)
