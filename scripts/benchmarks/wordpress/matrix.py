import csv
import json
from collections import defaultdict
from pathlib import Path
from statistics import median

fields = [
    "stage", "route", "mode", "encoding", "samples", "sql", "sql_ms_p50",
    "wp_cache_hits", "wp_cache_misses", "redis_commands", "redis_input_bytes",
    "redis_output_bytes", "redis_keys", "redis_dataset_bytes",
    "php_ms_p50", "php_cpu_ms_from_mu_load_p50", "http_ms_p50", "html_bytes", "response_body_bytes", "php_opcache", "opcache_used_bytes",
]
def middle(rows, value):
    numbers = [v for row in rows if (v := value(row)) is not None]
    return round(median(numbers), 3) if numbers else ""

def redis_stat(row, key):
    if key in ("redis_input", "redis_output") and key in row and not row["redis"]:
        return 0
    return row.get(key)

with open("matrix.csv", "w", newline="") as out:
    writer = csv.writer(out)
    writer.writerow(fields)
    for filename in ("results.jsonl", "extended.jsonl", "query.jsonl"):
        if not Path(filename).is_file():
            continue
        for line in Path(filename).read_text().splitlines():
            data = json.loads(line)
            groups = defaultdict(list)
            for row in data["rows"]:
                mode = row.get("page_cache") or data.get("mode", data.get("label"))
                groups[(mode, row.get("encoding", "identity"))].append(row)
            for (mode, encoding), rows in groups.items():
                def metrics(row):
                    if mode == "HIT":
                        return {"sql": 0}
                    return (row.get("metrics") or {}) if "metrics" in row else row
                writer.writerow([
                    data.get("stage", "wordpress-elementor-polylang"),
                    data.get("path", data.get("route")), mode, encoding, len(rows),
                    *[middle(rows, lambda row: metrics(row).get(key))
                      for key in ("sql", "sql_ms", "cache_hits", "cache_misses")],
                    middle(rows, lambda row: sum(row["redis"].values())),
                    *[middle(rows, lambda row: redis_stat(row, key)) for key in
                      ("redis_input", "redis_output", "redis_keys", "redis_dataset_bytes")],
                    middle(rows, lambda row: metrics(row).get("php_ms")),
                    middle(rows, lambda row: metrics(row).get("php_cpu_ms_from_mu_load")),
                    middle(rows, lambda row: row.get("http_ms")),
                    middle(rows, lambda row: row.get("html_bytes", row.get("bytes"))),
                    middle(rows, lambda row: row.get("wire_body_bytes", row.get("bytes"))),
                    rows[0].get("opcache", ""),
                    middle(rows, lambda row: row.get("opcache_used_bytes")),
                ])
