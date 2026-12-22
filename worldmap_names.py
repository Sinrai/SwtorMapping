#!/usr/bin/env python3
"""Resolve SWTOR map page display names from the local game install."""

from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW_ROOT = ROOT / "raw_jedipedia"
CACHE_PATH = RAW_ROOT / "worldmap_en.json"
WORLDMAP_STB_PATH = "/resources/en-us/str/sys/worldmap.stb"
GOM_MAPDATA_LIST = "4611686042955270002"
GOM_MAP_NAME = "4611686020073980011"
GOM_LOC_RETRIEVER = "4611686102842470023"
GOM_STRING_ID = "4611686093000569992"

SWTOR_ASSET_CANDIDATES = (
    Path.home() / ".local/share/Steam/steamapps/common/Star Wars - The Old Republic/Assets",
    Path.home() / ".steam/steam/steamapps/common/Star Wars - The Old Republic/Assets",
)


def normalize_display_name(text: str) -> str:
    cleaned = text.replace("<br>", " ").replace("<br/>", " ").replace("<br />", " ")
    return " ".join(cleaned.split())


def _rot(value: int, bits: int) -> int:
    value &= 0xFFFFFFFF
    return ((value << bits) | (value >> (32 - bits))) & 0xFFFFFFFF


def _mix(a: int, b: int, c: int) -> tuple[int, int, int]:
    a = (a - c) & 0xFFFFFFFF
    a ^= _rot(c, 4)
    c = (c + b) & 0xFFFFFFFF
    b = (b - a) & 0xFFFFFFFF
    b ^= _rot(a, 6)
    a = (a + c) & 0xFFFFFFFF
    c = (c - b) & 0xFFFFFFFF
    c ^= _rot(b, 8)
    b = (b + a) & 0xFFFFFFFF
    a = (a - c) & 0xFFFFFFFF
    a ^= _rot(c, 16)
    c = (c + b) & 0xFFFFFFFF
    b = (b - a) & 0xFFFFFFFF
    b ^= _rot(a, 19)
    a = (a + c) & 0xFFFFFFFF
    c = (c - b) & 0xFFFFFFFF
    c ^= _rot(b, 4)
    b = (b + a) & 0xFFFFFFFF
    return a, b, c


def _final(a: int, b: int, c: int) -> tuple[int, int, int]:
    c ^= b
    c = (c - _rot(b, 14)) & 0xFFFFFFFF
    a ^= c
    a = (a - _rot(c, 11)) & 0xFFFFFFFF
    b ^= a
    b = (b - _rot(a, 25)) & 0xFFFFFFFF
    c ^= b
    c = (c - _rot(b, 16)) & 0xFFFFFFFF
    a ^= c
    a = (a - _rot(c, 4)) & 0xFFFFFFFF
    b ^= a
    b = (b - _rot(a, 14)) & 0xFFFFFFFF
    c ^= b
    c = (c - _rot(b, 24)) & 0xFFFFFFFF
    return a, b, c


def hashlittle2(data: bytes) -> tuple[int, int]:
    length = lenpos = len(data)
    a = b = c = (0xDEADBEEF + length) & 0xFFFFFFFF
    pos = 0
    while lenpos > 12:
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        c = (c + data[pos + 8] + (data[pos + 9] << 8) + (data[pos + 10] << 16) + (data[pos + 11] << 24)) & 0xFFFFFFFF
        a, b, c = _mix(a, b, c)
        pos += 12
        lenpos -= 12

    if lenpos == 12:
        c = (c + data[pos + 8] + (data[pos + 9] << 8) + (data[pos + 10] << 16) + (data[pos + 11] << 24)) & 0xFFFFFFFF
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 11:
        c = (c + data[pos + 8] + (data[pos + 9] << 8) + (data[pos + 10] << 16)) & 0xFFFFFFFF
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 10:
        c = (c + data[pos + 8] + (data[pos + 9] << 8)) & 0xFFFFFFFF
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 9:
        c = (c + data[pos + 8]) & 0xFFFFFFFF
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 8:
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16) + (data[pos + 7] << 24)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 7:
        b = (b + data[pos + 4] + (data[pos + 5] << 8) + (data[pos + 6] << 16)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 6:
        b = (b + data[pos + 4] + (data[pos + 5] << 8)) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 5:
        b = (b + data[pos + 4]) & 0xFFFFFFFF
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 4:
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16) + (data[pos + 3] << 24)) & 0xFFFFFFFF
    elif lenpos == 3:
        a = (a + data[pos] + (data[pos + 1] << 8) + (data[pos + 2] << 16)) & 0xFFFFFFFF
    elif lenpos == 2:
        a = (a + data[pos] + (data[pos + 1] << 8)) & 0xFFFFFFFF
    elif lenpos == 1:
        a = (a + data[pos]) & 0xFFFFFFFF
    if lenpos == 0:
        return c, b
    _a, b, c = _final(a, b, c)
    return c, b


def swtor_filename_hash(path: str) -> int:
    primary, secondary = hashlittle2(path.lower().encode("utf-8"))
    return (secondary << 32) | primary


def parse_stb(data: bytes) -> dict[str, str]:
    if len(data) < 7:
        return {}
    count = struct.unpack_from("<I", data, 3)[0]
    pos = 7
    entries: list[tuple[str, int, int]] = []
    for _ in range(count):
        if pos + 24 > len(data):
            break
        string_id = str(struct.unpack_from("<Q", data, pos)[0])
        pos += 14
        length = struct.unpack_from("<I", data, pos)[0]
        pos += 4
        offset = struct.unpack_from("<I", data, pos)[0]
        pos += 8
        entries.append((string_id, offset, length))
    table: dict[str, str] = {}
    for string_id, offset, length in entries:
        if offset + length <= len(data):
            table[string_id] = data[offset : offset + length].decode("utf-8", errors="replace")
    return table


def find_swtor_assets() -> Path | None:
    for path in SWTOR_ASSET_CANDIDATES:
        if path.is_dir():
            return path
    return None


def _read_myp_file(archive_path: Path, wanted_hash: int) -> bytes | None:
    import zstandard

    with archive_path.open("rb") as stream:
        header = stream.read(28)
        if len(header) < 28 or header[:4] != b"MYP\x00":
            return None
        _magic, version, _endian, index_offset, _capacity, _count = struct.unpack("<iiiqii", header)
        file_size = archive_path.stat().st_size
        next_table = index_offset
        while next_table and next_table < file_size:
            stream.seek(next_table)
            capacity = struct.unpack("<i", stream.read(4))[0]
            next_table = struct.unpack("<q", stream.read(8))[0]
            for _ in range(capacity):
                entry = stream.read(34)
                if len(entry) < 34:
                    return None
                offset = struct.unpack_from("<Q", entry, 0)[0]
                if offset == 0:
                    continue
                header_size = struct.unpack_from("<I", entry, 8)[0]
                compressed_size = struct.unpack_from("<I", entry, 12)[0]
                decompressed_size = struct.unpack_from("<I", entry, 16)[0]
                file_hash = struct.unpack_from("<Q", entry, 20)[0]
                compression = struct.unpack_from("<H", entry, 32)[0]
                if file_hash != wanted_hash:
                    continue
                stream.seek(offset + header_size)
                payload = stream.read(compressed_size if compression else decompressed_size)
                if compression:
                    payload = zstandard.ZstdDecompressor().decompress(payload) if version == 6 else zlib.decompress(payload)
                if len(payload) == decompressed_size:
                    return payload
                return None
    return None


def extract_worldmap_table() -> dict[str, str]:
    assets = find_swtor_assets()
    if assets is None:
        return {}
    wanted = swtor_filename_hash(WORLDMAP_STB_PATH)
    archives = sorted(path for path in assets.glob("*.tor") if "_test_" not in path.name.lower())
    preferred = [path for path in archives if "en-us_global" in path.name.lower()]
    for archive in preferred + [path for path in archives if path not in preferred]:
        data = _read_myp_file(archive, wanted)
        if data:
            return parse_stb(data)
    return {}


def load_worldmap_table() -> dict[str, str]:
    if CACHE_PATH.is_file():
        cached = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        if isinstance(cached, dict) and cached:
            return {str(key): str(value) for key, value in cached.items()}
    table = extract_worldmap_table()
    if table:
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(table, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return table


def mapdata_display_names(zone_dir: Path, strings: dict[str, str] | None = None) -> dict[str, str]:
    strings = strings if strings is not None else load_worldmap_table()
    if not strings:
        return {}
    mapdata_files = sorted(zone_dir.glob("*.mapdata.json"))
    if not mapdata_files:
        return {}
    data = json.loads(mapdata_files[0].read_text(encoding="utf-8"))
    pages = data.get(GOM_MAPDATA_LIST)
    if not isinstance(pages, list):
        return {}
    names: dict[str, str] = {}
    for page in pages:
        if not isinstance(page, dict):
            continue
        map_name = page.get(GOM_MAP_NAME)
        loc = page.get(GOM_LOC_RETRIEVER)
        if not isinstance(map_name, str) or not map_name or not isinstance(loc, dict):
            continue
        string_id = None
        for entry in loc.values():
            if isinstance(entry, dict) and entry.get(GOM_STRING_ID):
                string_id = str(entry.get(GOM_STRING_ID))
                break
        text = strings.get(string_id or "")
        if text:
            names[map_name] = normalize_display_name(text)
    return names
