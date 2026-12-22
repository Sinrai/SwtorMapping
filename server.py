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
REVIEW_PATH = ROOT / "outdoor_review.json"
SLUG_RE = re.compile(r"^[a-z0-9_]+$")
ZONE_ROUTE_RE = re.compile(r"^/api/zones/([a-z0-9_]+)/(zone|mapnotes)$")
DECISION_VALUES = {"accept", "reject"}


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
    for threshold_name in ("region_zoom_threshold", "link_zoom_threshold"):
        threshold = payload.get(threshold_name)
        if threshold is not None:
            try:
                float(threshold)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"{threshold_name} must be a number.") from exc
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
        role = map_def.get("role")
        if role not in {"world", "outdoor", "interior"}:
            raise ValueError(f'maps[{index}].role must be "world", "outdoor", or "interior".')
        interior = map_def.get("interior")
        if role == "interior":
            if not isinstance(interior, str) or not interior:
                raise ValueError(f"maps[{index}].interior is required when role is interior.")
        elif interior not in (None, ""):
            raise ValueError(f"maps[{index}].interior must be null unless role is interior.")
        else:
            map_def["interior"] = None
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
        view = entry.get("view")
        if view is not None and (not isinstance(view, str) or not view):
            raise ValueError(f"mapnotes[{index}].view must be a non-empty string.")
        target_view = entry.get("target_view")
        if target_view is not None and (not isinstance(target_view, str) or not target_view):
            raise ValueError(f"mapnotes[{index}].target_view must be a non-empty string.")
        target_position = entry.get("target_position")
        if target_position is not None and (
            not isinstance(target_position, list) or len(target_position) < 2
        ):
            raise ValueError(f"mapnotes[{index}].target_position must be [x, z].")
    return payload


def load_review() -> dict:
    if not REVIEW_PATH.is_file():
        return {"decisions": {}}
    try:
        data = json.loads(REVIEW_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {"decisions": {}}
    decisions = data.get("decisions") if isinstance(data, dict) else None
    if not isinstance(decisions, dict):
        return {"decisions": {}}
    cleaned = {}
    for key, value in decisions.items():
        if isinstance(key, str) and value in DECISION_VALUES:
            cleaned[key] = value
    return {"decisions": cleaned}


def validate_review_payload(payload: object) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Review payload must be an object.")
    decisions = payload.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError("decisions must be an object.")
    cleaned = {}
    for key, value in decisions.items():
        if not isinstance(key, str) or "/" not in key:
            raise ValueError("Each decision key must be zone/map.")
        if value not in DECISION_VALUES:
            raise ValueError('Each decision must be "accept" or "reject".')
        cleaned[key] = value
    return {"decisions": cleaned}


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
        if path.endswith((".json", ".js", ".css", ".html")) or path in {"/", "/editor.html", "/review.html"}:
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
        if parsed.path == "/api/outdoor-review":
            self._send_json(200, load_review())
            return
        super().do_GET()

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/outdoor-review":
            try:
                data = validate_review_payload(self._read_json_body())
                atomic_write(REVIEW_PATH, json.dumps(data, indent=2) + "\n")
            except json.JSONDecodeError:
                self._send_json(400, {"error": "Request body is not valid JSON."})
                return
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
                return
            except OSError as exc:
                self._send_json(500, {"error": str(exc)})
                return
            self._send_json(200, {"ok": True, "file": "outdoor_review.json"})
            return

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
                atomic_write(zone_dir / "zone.json", format_json_compact_numeric_arrays(data))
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
    print(f"Review: http://{args.host}:{args.port}/review.html")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
