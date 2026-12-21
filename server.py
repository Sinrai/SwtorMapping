#!/usr/bin/env python3
"""Local map server with asset-editing write endpoints."""

from __future__ import annotations

import argparse
import json
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / "assets"
SLUG_RE = re.compile(r"^[a-z0-9_]+$")
ZONE_ROUTE_RE = re.compile(r"^/api/zones/([a-z0-9_]+)/(zone|mapnotes)$")


def format_json_compact_numeric_arrays(data: object) -> str:
    text = json.dumps(data, indent=2)
    array_block_re = re.compile(r"\[\n((?:\s*-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?,?\n)+)\s*\]")

    def _replace(match: re.Match[str]) -> str:
        values = [line.strip().rstrip(",") for line in match.group(1).splitlines() if line.strip()]
        return "[" + ", ".join(values) + "]"

    return array_block_re.sub(_replace, text) + "\n"


def list_zones() -> list[dict]:
    zones = []
    if not ASSETS.is_dir():
        return zones
    for zone_dir in sorted(path for path in ASSETS.iterdir() if path.is_dir()):
        zone_json = zone_dir / "zone.json"
        if not zone_json.is_file():
            continue
        try:
            data = json.loads(zone_json.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            data = {}
        zones.append(
            {
                "slug": zone_dir.name,
                "name": str(data.get("zone_name") or zone_dir.name),
                "world_map": data.get("world_map"),
            }
        )
    return zones


def zone_dir_for(slug: str) -> Path:
    if not SLUG_RE.fullmatch(slug):
        raise ValueError("Invalid zone slug.")
    path = (ASSETS / slug).resolve()
    if path.parent != ASSETS.resolve() or not path.is_dir():
        raise ValueError(f"Unknown zone: {slug}")
    return path


def validate_zone_payload(payload: object, slug: str) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("zone.json must be an object.")
    maps = payload.get("maps")
    if not isinstance(maps, list):
        raise ValueError("zone.json must contain a maps array.")
    world_map = payload.get("world_map")
    if world_map is not None and not isinstance(world_map, str):
        raise ValueError("world_map must be a string or null.")
    default_zoom = payload.get("default_zoom")
    if default_zoom is not None:
        try:
            float(default_zoom)
        except (TypeError, ValueError) as exc:
            raise ValueError("default_zoom must be a number or null.") from exc
    names = set()
    for index, map_def in enumerate(maps):
        if not isinstance(map_def, dict):
            raise ValueError(f"maps[{index}] must be an object.")
        name = map_def.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError(f"maps[{index}].name is required.")
        names.add(name)
        if not isinstance(map_def.get("image"), str) or not map_def.get("image"):
            raise ValueError(f"maps[{index}].image is required.")
        bounds = map_def.get("bounds")
        if (
            not isinstance(bounds, list)
            or len(bounds) != 2
            or not all(isinstance(pair, list) and len(pair) == 2 for pair in bounds)
        ):
            raise ValueError(f"maps[{index}].bounds must be [[minX, minY], [maxX, maxY]].")
    if world_map and world_map not in names:
        raise ValueError(f'world_map "{world_map}" is not in maps.')
    payload["zone_slug"] = slug
    return payload


def validate_mapnotes_payload(payload: object) -> list:
    if not isinstance(payload, list):
        raise ValueError("mapnotes.json must be an array.")
    for index, entry in enumerate(payload):
        if not isinstance(entry, dict):
            raise ValueError(f"mapnotes[{index}] must be an object.")
        position = entry.get("position")
        if not isinstance(position, list) or len(position) < 2:
            raise ValueError(f"mapnotes[{index}].position must be [x, z].")
    return payload


def atomic_write(path: Path, text: str) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(text, encoding="utf-8")
    tmp_path.replace(path)


class MapRequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format: str, *args) -> None:
        print("[%s] %s" % (self.log_date_time_string(), format % args))

    def end_headers(self) -> None:
        path = urlparse(self.path).path
        if path.endswith((".json", ".js", ".css", ".html")) or path in {"/", "/editor.html"}:
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> object:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            raise ValueError("Request body is empty.")
        if length > 20_000_000:
            raise ValueError("Request body is too large.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/zones":
            self._send_json(200, {"zones": list_zones()})
            return
        super().do_GET()

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        match = ZONE_ROUTE_RE.fullmatch(unquote(parsed.path))
        if not match:
            self._send_json(404, {"error": "Unknown API route."})
            return

        slug, kind = match.groups()
        try:
            zone_dir = zone_dir_for(slug)
            payload = self._read_json_body()
            if kind == "zone":
                data = validate_zone_payload(payload, slug)
                atomic_write(zone_dir / "zone.json", json.dumps(data, indent=2) + "\n")
            else:
                data = validate_mapnotes_payload(payload)
                atomic_write(zone_dir / "mapnotes.json", format_json_compact_numeric_arrays(data))
        except json.JSONDecodeError:
            self._send_json(400, {"error": "Request body is not valid JSON."})
            return
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
            return
        except OSError as exc:
            self._send_json(500, {"error": str(exc)})
            return

        self._send_json(200, {"ok": True, "zone": slug, "file": f"{kind}.json"})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Serve the SWTOR map viewer and asset editor.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    return parser


def main() -> int:
    args = build_parser().parse_args()
    server = ThreadingHTTPServer((args.host, args.port), MapRequestHandler)
    print(f"Viewer: http://{args.host}:{args.port}/")
    print(f"Editor: http://{args.host}:{args.port}/editor.html")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
