#!/usr/bin/env python3
"""Classify maps into world/outdoor/interior views and pair map links."""

from __future__ import annotations

import argparse
import html
import json
import math
import re
from collections import defaultdict, deque
from pathlib import Path

import numpy as np
from PIL import Image

from worldmap_names import mapdata_display_names

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / "assets"
RAW_ROOT = ROOT / "raw_jedipedia"
OUTDOOR_REVIEW_PATH = ROOT / "outdoor_review.json"
MAPNOTE_ENTRY_RE = re.compile(r"<k>(\d+)</k>\s*<e>\s*<node>(.*?)</node>\s*</e>", re.DOTALL)
MAPNOTE_FIELD_RE = re.compile(r"<f name='([^']+)'>(.*?)</f>", re.DOTALL)

INTERIOR_RE = re.compile(
    r"(^|_)("
    r"int|interior|garage|hangar|cave|caves|cantina|warehouse|spaceport|"
    r"medbay|medical|armory|house|palace|bunker|tunnel|tunnels|hideout|"
    r"stronghold|compound|factory|office|vault|tomb|academy|floor|skyscraper|"
    r"airlock|lobby|building|bldg|lab|prison|citadel|estate|shrine|"
    r"room|penthouse|station|apartment|apt|tower|mansion|hotel|museum|"
    r"safehouse|facility|sewer|mine"
    r")(_|$)",
    re.IGNORECASE,
)
HUB_OUTDOOR_RE = re.compile(
    r"^map_hub0*\d+(?:_(?:imperial|republic))?$",
    re.IGNORECASE,
)
TOKEN_RE = re.compile(r"[a-z]+|\d+")
STOP_TOKENS = {
    "to",
    "the",
    "map",
    "mpn",
    "wnkdest",
    "int",
    "que",
    "level",
    "lvl",
    "fl",
    "floor",
    "from",
    "txt",
    "poi",
}
GENERIC_TOKENS = {
    "tomb",
    "cave",
    "house",
    "hub",
    "imperial",
    "republic",
    "imp",
    "rep",
    "main",
    "area",
    "lower",
    "upper",
    "north",
    "south",
}
TOKEN_SYNONYMS = {
    "imp": "imperial",
    "rep": "republic",
    "spy": "agent",
}
MERGE_OVERLAP_THRESHOLD = 0.05
MERGE_ALPHA_CUTOFF = 1
MERGE_NEAR_GAP = 2.0
OUTDOOR_DEST_TOKENS = {
    "submap",
    "surface",
    "outdoor",
    "overworld",
    "outside",
}
PAIR_DISTANCE = 1.7
RETURN_MATCH_DISTANCE = 2.0
INFER_NEAR_DISTANCE = 12.0
TAXI_DEDUP_DISTANCE = 15.0
TAXI_LOOKUP_PATH = RAW_ROOT / "taxi_points.json"
PARENT_MAP_ALIASES = {
    "map_hub1_rep_skavaks_hangar": "map_hub1_rep_hangar_skavaks",
    "map_hub2_int_rak_blownvault_01": "map_hub2_int_rak_blowvault_01",
    "map_hub3_int_legerdemain2": "map_hub3_int_legerdemain",
    "map_hub1_republic_tunnels_smuggler": "map_hub1_republic_tunnel_smuggler",
    "perimeter": "base_camp_perimeter",
    "map_spaceport": "map_int_spaceport_spaceport",
    "map_poison_pit_cantina": "map_int_jiguuna_cantina",
    "map_sewers_01": "map_int_sewer_tunnel",
    "map_int_gas_mining_facility_basement": "map_int_gas_mining_facility_level_basement",
    "map_act_i_warrior": "map_int_act_i_warrior_safehouse",
    "map_act_i_spy": "map_int_act_i_spy_eagles_hideout",
    "map_int_mining_operations_level_01": "map_int_small_mining_operations_level_1",
    "map_int_mining_operations_level_02": "map_int_small_mining_operations_level_2",
    "map_int_mining_operations_basement": "map_int_small_mining_operations_level_basement",
    "map_tarlem_shuttlepads": "map_tarlem_shuttle_pads",
    "map_the_giants_spear_wilds": "map_giants_spear_wilds",
    "map_hub2_imp_duros_plaza_section_01": "map_hub2_imp_duros",
    "map_hub2_imp_duros_plaza_section_03": "map_hub2_imp_duros",
    "map_hub1_rep_green_damaged_casino_elevator": "map_hub1_rep_green_damaged_casino",
    "map_hub2_imp_duros_slums_catwalks": "map_hub2_imp_duros_catwalks",
    "map_garage_imperial_airlock_trooper": "map_garage_republic_airlock_trooper",
    "map_garage_imperial_airlock_consular": "map_garage_republic_airlock_consular",
    "map_garage_imperial_airlock_knight": "map_garage_republic_airlock_knight",
    "map_garage_imperial_airlock_smuggler": "map_garage_republic_airlock_smuggler",
    "twilek_city_exterior": "city_exterior",
    "map_int_forge_cave01": "map_int_forge_approach_cave01",
    "map_int_forge_cave02": "map_int_forge_approach_cave02",
    "map_int_acropolis": "map_int_forge_approach_acropolis",
    "map_int_waterfall_cave": "map_int_river_valley_cave01",
    "map_revan_final_area": "map_revan_final_area_2",
    "map_rep_space_garage": "map_space_garage",
    "map_arms_factory": "map_int_arms_factory",
}


def format_json_compact_numeric_arrays(data: object) -> str:
    text = json.dumps(data, indent=2)
    array_block_re = re.compile(r"\[\n((?:\s*-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?,?\n)+)\s*\]")

    def _replace(match: re.Match[str]) -> str:
        values = [line.strip().rstrip(",") for line in match.group(1).splitlines() if line.strip()]
        return "[" + ", ".join(values) + "]"

    return array_block_re.sub(_replace, text) + "\n"


def map_area(bounds: list) -> float:
    (min_x, min_y), (max_x, max_y) = bounds
    return abs(max_x - min_x) * abs(max_y - min_y)


def point_in_bounds(x: float, z: float, bounds: list) -> bool:
    (min_x, min_y), (max_x, max_y) = bounds
    y = -z
    return min_x <= x <= max_x and min_y <= y <= max_y


def bounds_overlap_ratio(a: list, b: list) -> float:
    (a_min_x, a_min_y), (a_max_x, a_max_y) = a
    (b_min_x, b_min_y), (b_max_x, b_max_y) = b
    overlap_w = max(0.0, min(a_max_x, b_max_x) - max(a_min_x, b_min_x))
    overlap_h = max(0.0, min(a_max_y, b_max_y) - max(a_min_y, b_min_y))
    overlap = overlap_w * overlap_h
    smaller = min(map_area(a), map_area(b))
    if smaller <= 0:
        return 0.0
    return overlap / smaller


def bounds_touch_or_near(a: list, b: list, gap: float = 2.0) -> bool:
    (a_min_x, a_min_y), (a_max_x, a_max_y) = a
    (b_min_x, b_min_y), (b_max_x, b_max_y) = b
    return not (
        a_max_x + gap < b_min_x
        or b_max_x + gap < a_min_x
        or a_max_y + gap < b_min_y
        or b_max_y + gap < a_min_y
    )


def interior_id_for(map_name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", map_name.lower()).strip("_")
    return slug or "interior"


def percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int(round((len(ordered) - 1) * fraction))))
    return ordered[index]


def is_hub_outdoor_name(map_name: str) -> bool:
    return bool(HUB_OUTDOOR_RE.match(map_name))


def is_interior_map_name(map_name: str) -> bool:
    lowered = map_name.lower()
    return (
        lowered.startswith("map_int_")
        or lowered.startswith("map_garage_")
        or "_int_" in lowered
        or "que_int_" in lowered
        or bool(INTERIOR_RE.search(lowered))
    )


def outdoor_extent_threshold(maps: list[dict], world_map: str | None) -> float:
    interior_areas: list[float] = []
    hub_areas: list[float] = []
    other_areas: list[float] = []
    for map_def in maps:
        name = str(map_def.get("name") or "")
        if world_map and name == world_map:
            continue
        area = map_area(map_def["bounds"])
        if is_hub_outdoor_name(name):
            hub_areas.append(area)
        elif is_interior_map_name(name):
            interior_areas.append(area)
        else:
            other_areas.append(area)

    typical_interior = percentile(interior_areas, 0.75)
    if typical_interior is None:
        typical_interior = percentile(other_areas, 0.5) or 0.0

    if hub_areas:
        return max(typical_interior * 3.0, min(hub_areas) * 0.12)

    threshold = max(typical_interior * 2.0, 1500.0)
    if other_areas and max(other_areas) < threshold:
        largest = max(other_areas)
        return largest * 0.4
    return threshold


def load_outdoor_overrides() -> set[tuple[str, str]]:
    if not OUTDOOR_REVIEW_PATH.is_file():
        return set()
    try:
        payload = json.loads(OUTDOOR_REVIEW_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return set()
    decisions = payload.get("decisions") if isinstance(payload, dict) else None
    if not isinstance(decisions, dict):
        return set()
    overrides = set()
    for key, decision in decisions.items():
        if decision != "accept" or not isinstance(key, str) or "/" not in key:
            continue
        zone_slug, map_name = key.split("/", 1)
        if zone_slug and map_name:
            overrides.add((zone_slug, map_name))
    return overrides


OUTDOOR_OVERRIDES = load_outdoor_overrides()


def classify_map_role(
    map_name: str,
    world_map: str | None,
    area: float,
    extent_threshold: float,
    zone_slug: str = "",
) -> str:
    if world_map and map_name == world_map:
        return "world"
    if (zone_slug, map_name) in OUTDOOR_OVERRIDES:
        return "outdoor"
    if is_hub_outdoor_name(map_name):
        return "outdoor"
    if is_interior_map_name(map_name):
        return "interior"
    if area >= extent_threshold:
        return "outdoor"
    return "interior"


def normalize_tokens(name: str) -> list[str]:
    cleaned = name.lower().removesuffix(".mpn")
    cleaned = re.sub(r"^(to_|wnkdest_|from_|txt_)", "", cleaned)
    tokens = []
    for part in TOKEN_RE.findall(cleaned):
        if part.isdigit():
            tokens.append(str(int(part)))
        elif part not in STOP_TOKENS:
            tokens.append(TOKEN_SYNONYMS.get(part, part))
    return tokens


def token_set(name: str) -> set[str]:
    return set(normalize_tokens(name))


def numbers_in(name: str) -> set[str]:
    return {token for token in normalize_tokens(name) if token.isdigit()}


def view_for_map(map_def: dict) -> str:
    if map_def.get("role") == "interior" and map_def.get("interior"):
        return str(map_def["interior"])
    return "outdoor"


def containing_maps(note: dict, maps: list[dict]) -> list[dict]:
    position = note.get("position")
    if not isinstance(position, list) or len(position) < 2:
        return []
    x = float(position[0])
    z = float(position[1])
    return [map_def for map_def in maps if point_in_bounds(x, z, map_def["bounds"])]


def smallest_map(maps: list[dict]) -> dict | None:
    if not maps:
        return None
    return min(maps, key=lambda map_def: map_area(map_def["bounds"]))


def on_outdoor_surface(containing: list[dict]) -> bool:
    return any(map_def.get("role") in {"world", "outdoor"} for map_def in containing)


def outdoor_destination(note_name: str, zone_slug: str, maps: list[dict]) -> bool:
    tokens = token_set(note_name)
    if tokens & OUTDOOR_DEST_TOKENS:
        return True
    slug_tokens = token_set(zone_slug.replace("_", " "))
    if slug_tokens and slug_tokens <= tokens and not (tokens - slug_tokens - {"submap", "lower", "upper", "valley", "wilds"}):
        return True
    outdoor_maps = [map_def for map_def in maps if map_def.get("role") in {"world", "outdoor"}]
    note_tokens = tokens - GENERIC_TOKENS
    if not note_tokens:
        return False
    for map_def in outdoor_maps:
        map_tokens = token_set(str(map_def.get("name") or "")) - GENERIC_TOKENS
        if note_tokens and note_tokens <= map_tokens and len(note_tokens) >= 1:
            distinctive = note_tokens - {"main"}
            if distinctive and distinctive <= map_tokens:
                return True
    return False


def floor_number(name: str) -> str | None:
    match = re.search(r"(?:level|floor|lvl)_?0*(\d+)", name.lower())
    if match:
        return str(int(match.group(1)))
    return None


def map_match_names(map_def: dict) -> list[str]:
    names = [str(map_def.get("name") or "")]
    display_name = str(map_def.get("display_name") or "")
    if display_name:
        names.append(display_name)
    return [name for name in names if name]


def faction_tokens(name: str) -> set[str]:
    tokens = token_set(name)
    found = set()
    if tokens & {"imp", "imperial"}:
        found.add("imperial")
    if tokens & {"rep", "republic"}:
        found.add("republic")
    return found


def factions_conflict(left: str, right: str) -> bool:
    left_factions = faction_tokens(left)
    right_factions = faction_tokens(right)
    return bool(left_factions and right_factions and left_factions.isdisjoint(right_factions))


def score_map_for_note(note_name: str, map_name: str) -> int:
    note_tokens = token_set(note_name)
    map_tokens = token_set(map_name)
    if not note_tokens or not map_tokens:
        return 0
    if factions_conflict(note_name, map_name):
        return 0
    note_floor = floor_number(note_name)
    map_floor = floor_number(map_name)
    if note_floor and map_floor and note_floor != map_floor:
        return 0
    note_numbers = numbers_in(note_name)
    map_numbers = numbers_in(map_name)
    if note_numbers and map_numbers and not note_numbers <= map_numbers:
        return 0
    overlap = note_tokens & map_tokens
    if not overlap:
        return 0
    distinctive = overlap - GENERIC_TOKENS
    note_distinctive = {token for token in note_tokens if token not in GENERIC_TOKENS and not token.isdigit()}
    if note_distinctive and not (note_distinctive & map_tokens):
        return 0
    if not distinctive and len(overlap) < 2:
        return 0
    score = len(overlap) * 2 + len(distinctive) * 3
    if note_numbers and note_numbers <= map_numbers:
        score += 4
    if note_floor and map_floor and note_floor == map_floor:
        score += 8
    elif note_floor and not map_floor:
        score -= 2
    return score


def score_map_def_for_note(note_name: str, map_def: dict) -> int:
    return max((score_map_for_note(note_name, name) for name in map_match_names(map_def)), default=0)


def extra_map_tokens(note_name: str, map_name: str) -> int:
    return len(token_set(map_name) - token_set(note_name))


def is_hidden_taxi_link(note: dict | None) -> bool:
    if not note:
        return False
    name = str(note.get("name") or "").lower()
    return "hidden" in name or "taxi" in name


def is_unpaired_hidden_taxi_link(note: dict) -> bool:
    return (
        note.get("type") == "maplink"
        and is_hidden_taxi_link(note)
        and not note.get("target_view")
    )


def arrival_note(note: dict, notes: list[dict]) -> dict | None:
    position = note.get("target_position")
    if not isinstance(position, list) or len(position) < 2:
        return None
    for other in notes:
        if other is note or other.get("type") not in {"maplink", "elevator"}:
            continue
        other_position = other.get("position")
        if not isinstance(other_position, list) or len(other_position) < 2:
            continue
        if abs(float(other_position[0]) - float(position[0])) < 0.01 and abs(
            float(other_position[1]) - float(position[1])
        ) < 0.01:
            return other
    return None


def destination_map(note: dict, notes: list[dict], maps: list[dict], world_map: str | None) -> dict | None:
    target_view = str(note.get("target_view") or "")
    if target_view and target_view != "outdoor":
        matches = [
            map_def
            for map_def in maps
            if map_def.get("name") == target_view or map_def.get("interior") == target_view
        ]
        if not matches:
            return None
        for map_def in matches:
            map_name = str(map_def.get("name") or "")
            if map_name == target_view or interior_id_for(map_name) == target_view:
                return map_def
        return matches[0]

    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    arrival = arrival_note(note, notes)
    if arrival is not None:
        outdoor_parents = []
        for tag in parse_parent_map_tags(arrival.get("parent_maps")):
            resolved = resolve_parent_map(tag, maps_by_name, world_map)
            if resolved is not None and resolved.get("role") == "outdoor" and resolved not in outdoor_parents:
                outdoor_parents.append(resolved)
        if outdoor_parents:
            return smallest_map(outdoor_parents)

    position = note.get("target_position") or note.get("position")
    if isinstance(position, list) and len(position) >= 2:
        probe = {"position": position}
        containing = containing_maps(probe, maps)
        outdoor = [map_def for map_def in containing if map_def.get("role") == "outdoor"]
        if outdoor:
            return smallest_map(outdoor)
        world = [map_def for map_def in containing if map_def.get("role") == "world"]
        if world:
            return world[0]
    if world_map:
        for map_def in maps:
            if map_def.get("name") == world_map:
                return map_def
    return None


def apply_display_names(maps: list[dict], notes: list[dict], zone_slug: str, world_map: str | None) -> None:
    zone_dir = raw_zone_dir(zone_slug)
    names = mapdata_display_names(zone_dir) if zone_dir is not None else {}
    for map_def in maps:
        display_name = names.get(str(map_def.get("name") or ""))
        if display_name:
            map_def["display_name"] = display_name
        else:
            map_def.pop("display_name", None)
    for note in notes:
        if note.get("type") not in {"maplink", "elevator"}:
            continue
        dest = destination_map(note, notes, maps, world_map)
        display_name = dest.get("display_name") if dest else None
        if not display_name and dest is not None:
            display_name = names.get(str(dest.get("name") or ""))
        if display_name:
            note["display_name"] = display_name
        else:
            note.pop("display_name", None)


def is_outdoor_region_transition(
    note: dict,
    partner: dict | None,
    maps: list[dict],
    zone_slug: str,
) -> bool:
    if note.get("type") != "maplink":
        return False
    target_view = str(note.get("target_view") or "")
    hidden_to_interior = (
        (is_hidden_taxi_link(note) or is_hidden_taxi_link(partner))
        and target_view
        and target_view != "outdoor"
    )
    if hidden_to_interior:
        return False
    if str(note.get("view") or "outdoor") != "outdoor":
        return False
    partner_view = str(partner.get("view") or "") if partner else ""
    if partner_view == "outdoor":
        return True
    if target_view == "outdoor":
        return True
    name = str(note.get("name") or "").lower()
    if "no_minimap" in name:
        return not (
            target_view
            and target_view != "outdoor"
            and partner is not None
            and partner_view == target_view
        )
    if target_view and target_view != "outdoor":
        return False
    inferred = infer_target_view(note, maps, zone_slug)
    if inferred == "outdoor":
        return True
    return False


def nearby_outdoor_transition_partner(note: dict, notes: list[dict]) -> dict | None:
    if note.get("type") != "maplink":
        return None
    if str(note.get("view") or "outdoor") != "outdoor":
        return None
    if is_hidden_taxi_link(note):
        return None
    target_view = str(note.get("target_view") or "")
    if target_view and target_view != "outdoor":
        return None
    for other in notes:
        if other is note or other.get("type") != "maplink":
            continue
        if str(other.get("view") or "outdoor") != "outdoor":
            continue
        if is_hidden_taxi_link(other):
            continue
        other_target = str(other.get("target_view") or "")
        if other_target and other_target != "outdoor":
            continue
        if note_distance(note, other) <= 2.0:
            return other
    return None


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")


def parse_parent_map_tags(raw: object) -> list[str]:
    if isinstance(raw, list):
        return [str(part).strip() for part in raw if str(part).strip()]
    if isinstance(raw, str) and raw.strip():
        return [part.strip() for part in raw.split(",") if part.strip()]
    return []


def normalize_map_key(name: str) -> str:
    key = name.lower().split(".", 1)[0]
    key = re.sub(r"(^|_)fl0*(\d+)", r"\1floor\2", key)
    key = re.sub(r"floor0+(\d+)", r"floor\1", key)
    key = re.sub(r"level_0+(\d+)", r"level_\1", key)
    key = key.replace("cantina01", "cantina_01").replace("cantina02", "cantina_02")
    key = key.replace("jiguuna", "jigunna").replace("vernillion", "vermillion")
    key = key.replace("nemro_palace", "nemros_palace")
    return key


def parent_map_variants(tag: str) -> list[str]:
    base = tag.split(".", 1)[0]
    variants = [tag, base]
    if base.startswith("map_") and not base.startswith("map_int_"):
        variants.append("map_int_" + base[4:])
    if base.startswith("map_int_"):
        variants.append("map_" + base[8:])
    if not base.startswith("map_"):
        variants.append("map_" + base)
    elif base.startswith("map_"):
        variants.append(base[4:])
    academy = re.fullmatch(r"map_int_academy0*(\d+)", base.lower())
    if academy:
        variants.append(f"map_int_sith_academy_floor0{int(academy.group(1))}")
        variants.append(f"map_int_sith_academy_floor{int(academy.group(1))}")
    if base.lower() == "map_int_academy_tomb":
        variants.append("map_int_sith_academy_tomb")
    korriban_aliases = {
        "map_int_arrival": "map_int_starting_area_page1",
        "map_int_tomb03_wing01": "map_int_tomb03_entry",
        "map_int_tomb03_wing02": "map_int_tomb03_vault",
        "map_int_tomb03_wing03": "map_int_tomb03_archives",
        "map_int_tomb04_fl01_south": "map_int_tomb04_entry",
        "map_int_tomb04_fl02": "map_int_tomb04_bottom_floor",
    }
    alias = korriban_aliases.get(base.lower())
    if alias:
        variants.append(alias)
    seen = []
    for variant in variants:
        if variant not in seen:
            seen.append(variant)
    return seen


def resolve_parent_map(tag: str, maps_by_name: dict[str, dict], world_map: str | None) -> dict | None:
    lowered = {name.lower(): map_def for name, map_def in maps_by_name.items()}
    keyed = {normalize_map_key(name): map_def for name, map_def in maps_by_name.items()}
    for variant in parent_map_variants(tag):
        if variant in maps_by_name:
            return maps_by_name[variant]
        if variant.lower() in lowered:
            return lowered[variant.lower()]
        matched = keyed.get(normalize_map_key(variant))
        if matched:
            return matched
    alias = PARENT_MAP_ALIASES.get(tag.split(".", 1)[0].lower())
    if alias:
        if alias in maps_by_name:
            return maps_by_name[alias]
        if alias.lower() in lowered:
            return lowered[alias.lower()]
    if world_map and world_map in maps_by_name:
        world_tags = {
            world_map.lower(),
            f"map_{world_map}".lower(),
            "map_world_map",
            "map_world",
            "world_map",
            "map_overworld",
        }
        tag_lower = tag.split(".", 1)[0].lower()
        if tag_lower in world_tags:
            return maps_by_name[world_map]
        if tag_lower.endswith(("_main", "_overworld", "_world")) and "int" not in tag_lower:
            return maps_by_name[world_map]
    return None


def quicktravel_view(note: dict, maps: list[dict], world_map: str | None, current_view: str) -> str:
    parents = parse_parent_map_tags(note.get("parent_maps"))
    if not parents:
        return current_view or "outdoor"
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    for tag in parents:
        map_def = resolve_parent_map(tag, maps_by_name, world_map)
        if map_def is not None and map_def.get("role") in {"world", "outdoor"}:
            return "outdoor"
    return current_view or "outdoor"


def view_from_parent_maps(note: dict, maps: list[dict], world_map: str | None) -> str | None:
    parents = parse_parent_map_tags(note.get("parent_maps"))
    if not parents:
        return None
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    resolved = []
    for tag in parents:
        map_def = resolve_parent_map(tag, maps_by_name, world_map)
        if map_def is not None and map_def not in resolved:
            resolved.append(map_def)
    if not resolved:
        return None
    interiors = [map_def for map_def in resolved if map_def.get("role") == "interior"]
    if interiors:
        host = smallest_map(interiors)
        return view_for_map(host) if host else "outdoor"
    return "outdoor"


def raw_zone_dir(zone_slug: str) -> Path | None:
    if not RAW_ROOT.is_dir() or not zone_slug:
        return None
    for path in RAW_ROOT.iterdir():
        if path.is_dir() and slugify(path.name) == zone_slug:
            return path
    return None


def load_raw_parent_maps(zone_slug: str) -> dict[tuple[str, float, float], list[str]]:
    zone_dir = raw_zone_dir(zone_slug)
    if zone_dir is None:
        return {}
    notes_path = zone_dir / "mapnotes.not"
    if not notes_path.is_file():
        notes_path = zone_dir / "mapnotes.txt"
    if not notes_path.is_file():
        return {}
    text = html.unescape(html.unescape(notes_path.read_text(encoding="utf-8")))
    lookup: dict[tuple[str, float, float], list[str]] = {}
    for _entry_id, node_body in MAPNOTE_ENTRY_RE.findall(text):
        fields = {name: value.strip() for name, value in MAPNOTE_FIELD_RE.findall(node_body)}
        template = fields.get("mpnTemplateFQN")
        position_raw = fields.get("mpnPosition")
        if not template or not position_raw:
            continue
        name = template.replace("\\", "/").rsplit("/", 1)[-1]
        parts = [part.strip() for part in position_raw.strip("()").split(",")]
        if len(parts) != 3:
            continue
        try:
            x = round(float(parts[0]), 5)
            z = round(float(parts[2]), 5)
        except ValueError:
            continue
        lookup[(name, x, z)] = parse_parent_map_tags(fields.get("ParentMapTag"))
    return lookup


def load_raw_note_heights(zone_slug: str) -> dict[tuple[str, float, float], float]:
    zone_dir = raw_zone_dir(zone_slug)
    if zone_dir is None:
        return {}
    notes_path = zone_dir / "mapnotes.not"
    if not notes_path.is_file():
        notes_path = zone_dir / "mapnotes.txt"
    if not notes_path.is_file():
        return {}
    text = html.unescape(html.unescape(notes_path.read_text(encoding="utf-8")))
    lookup: dict[tuple[str, float, float], float] = {}
    for _entry_id, node_body in MAPNOTE_ENTRY_RE.findall(text):
        fields = {name: value.strip() for name, value in MAPNOTE_FIELD_RE.findall(node_body)}
        template = fields.get("mpnTemplateFQN")
        position_raw = fields.get("mpnPosition")
        if not template or not position_raw:
            continue
        name = template.replace("\\", "/").rsplit("/", 1)[-1]
        parts = [part.strip() for part in position_raw.strip("()").split(",")]
        if len(parts) != 3:
            continue
        try:
            x = round(float(parts[0]), 5)
            y = float(parts[1])
            z = round(float(parts[2]), 5)
        except ValueError:
            continue
        lookup[(name, x, z)] = y
    return lookup


def normalize_mpn_fqn(template_fqn: str) -> str:
    normalized = template_fqn.replace("\\", "/").lstrip("/")
    if normalized.lower().startswith("server/"):
        normalized = normalized[7:]
    if normalized.lower().endswith(".mpn"):
        normalized = normalized[:-4]
    return normalized.replace("/", ".")


def load_taxi_lookup() -> dict[str, dict]:
    if not TAXI_LOOKUP_PATH.is_file():
        return {}
    data = json.loads(TAXI_LOOKUP_PATH.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def note_distance(left: dict, right: dict) -> float | None:
    left_pos = left.get("position")
    right_pos = right.get("position")
    if not isinstance(left_pos, list) or not isinstance(right_pos, list):
        return None
    if len(left_pos) < 2 or len(right_pos) < 2:
        return None
    try:
        return math.hypot(float(left_pos[0]) - float(right_pos[0]), float(left_pos[1]) - float(right_pos[1]))
    except (TypeError, ValueError):
        return None


def nearby_normal_quicktravel(note: dict, notes: list[dict]) -> bool:
    for other in notes:
        if other is note or other.get("type") != "quicktravel" or other.get("venture") is True:
            continue
        distance = note_distance(note, other)
        if distance is not None and distance <= TAXI_DEDUP_DISTANCE:
            return True
    return False


def parse_raw_taxi_notes(zone_slug: str) -> list[dict]:
    zone_dir = raw_zone_dir(zone_slug)
    if zone_dir is None:
        return []
    notes_path = zone_dir / "mapnotes.not"
    if not notes_path.is_file():
        notes_path = zone_dir / "mapnotes.txt"
    if not notes_path.is_file():
        return []
    lookup = load_taxi_lookup()
    text = html.unescape(html.unescape(notes_path.read_text(encoding="utf-8")))
    notes: list[dict] = []
    for _entry_id, node_body in MAPNOTE_ENTRY_RE.findall(text):
        fields = {name: value.strip() for name, value in MAPNOTE_FIELD_RE.findall(node_body)}
        template = fields.get("mpnTemplateFQN")
        position_raw = fields.get("mpnPosition")
        if not template or not position_raw:
            continue
        path = template.replace("\\", "/").lower()
        filename = path.rsplit("/", 1)[-1]
        if "/taxi/" not in path or "kick_point" in filename or "breadcrumb" in filename:
            continue
        parts = [part.strip() for part in position_raw.strip("()").split(",")]
        if len(parts) != 3:
            continue
        try:
            x = float(parts[0])
            z = float(parts[2])
        except ValueError:
            continue
        marker = {
            "name": template.replace("\\", "/").rsplit("/", 1)[-1],
            "type": "quicktravel",
            "position": [x, z],
            "angle": 0.0,
            "view": "outdoor",
            "template": normalize_mpn_fqn(template),
            "venture": False,
        }
        parent_maps = parse_parent_map_tags(fields.get("ParentMapTag"))
        if parent_maps:
            marker["parent_maps"] = parent_maps
        info = lookup.get(marker["template"])
        if isinstance(info, dict):
            display_name = info.get("display_name")
            faction = info.get("faction")
            if isinstance(display_name, str) and display_name.strip():
                marker["display_name"] = display_name.strip()
            if isinstance(faction, str) and faction:
                marker["faction"] = faction
        notes.append(marker)
    return notes


def restore_raw_link_notes(notes: list[dict], zone_slug: str) -> list[dict]:
    zone_dir = raw_zone_dir(zone_slug)
    if zone_dir is None:
        return notes
    notes_path = zone_dir / "mapnotes.not"
    if not notes_path.is_file():
        notes_path = zone_dir / "mapnotes.txt"
    if not notes_path.is_file():
        return notes
    from process_zone import parse_filtered_mapnotes

    existing = {
        (
            str(note.get("name") or ""),
            round(float(note["position"][0]), 5),
            round(float(note["position"][1]), 5),
        )
        for note in notes
        if isinstance(note.get("position"), list) and len(note.get("position")) >= 2
    }
    restored = list(notes)
    for raw_note in parse_filtered_mapnotes(notes_path):
        if raw_note.get("type") not in {"maplink", "elevator"}:
            continue
        position = raw_note.get("position")
        if not isinstance(position, list) or len(position) < 2:
            continue
        key = (
            str(raw_note.get("name") or ""),
            round(float(position[0]), 5),
            round(float(position[1]), 5),
        )
        if key in existing:
            continue
        restored.append(raw_note)
        existing.add(key)
    return restored


def import_taxi_notes(notes: list[dict], zone_slug: str) -> list[dict]:
    existing = {
        (
            str(note.get("name") or ""),
            round(float(note["position"][0]), 5),
            round(float(note["position"][1]), 5),
        )
        for note in notes
        if isinstance(note.get("position"), list) and len(note.get("position")) >= 2
    }
    merged = list(notes)
    for taxi in parse_raw_taxi_notes(zone_slug):
        key = (
            str(taxi.get("name") or ""),
            round(float(taxi["position"][0]), 5),
            round(float(taxi["position"][1]), 5),
        )
        if key in existing:
            continue
        if nearby_normal_quicktravel(taxi, merged):
            continue
        merged.append(taxi)
        existing.add(key)
    return merged


def attach_parent_maps(notes: list[dict], zone_slug: str) -> None:
    lookup = load_raw_parent_maps(zone_slug)
    heights = load_raw_note_heights(zone_slug)
    for note in notes:
        position = note.get("position") or [0, 0]
        try:
            key = (str(note.get("name") or ""), round(float(position[0]), 5), round(float(position[1]), 5))
        except (TypeError, ValueError, IndexError):
            key = None
        existing = parse_parent_map_tags(note.get("parent_maps"))
        if existing:
            note["parent_maps"] = existing
        elif key is not None:
            parents = lookup.get(key)
            if parents:
                note["parent_maps"] = parents
        if key is not None and key in heights:
            note["_height"] = heights[key]


def note_parent_maps(note: dict) -> list[str]:
    return parse_parent_map_tags(note.get("parent_maps"))


def pair_destination_score(left: dict, right: dict) -> int:
    score = 0
    left_name = str(left.get("name") or "")
    right_name = str(right.get("name") or "")
    for parent in note_parent_maps(right):
        score += max(0, score_map_for_note(left_name, parent))
    for parent in note_parent_maps(left):
        score += max(0, score_map_for_note(right_name, parent))
    return score


def note_height_delta(left: dict, right: dict) -> float:
    try:
        return abs(float(left.get("_height")) - float(right.get("_height")))
    except (TypeError, ValueError):
        return 0.0


def parents_include_unresolved_interior(
    note: dict,
    maps: list[dict],
    world_map: str | None,
) -> bool:
    parents = note_parent_maps(note)
    if not parents:
        return False
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    resolved_any = False
    unresolved_interior = False
    for tag in parents:
        map_def = resolve_parent_map(tag, maps_by_name, world_map)
        if map_def is not None:
            resolved_any = True
            continue
        if is_interior_map_name(tag.split(".", 1)[0]):
            unresolved_interior = True
    return unresolved_interior and not resolved_any


def parents_resolve_to_outdoor(
    note: dict,
    maps: list[dict],
    world_map: str | None,
) -> bool:
    parents = note_parent_maps(note)
    if not parents:
        return False
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    resolved = []
    for tag in parents:
        map_def = resolve_parent_map(tag, maps_by_name, world_map)
        if map_def is not None and map_def not in resolved:
            resolved.append(map_def)
    if not resolved:
        return False
    return all(map_def.get("role") in {"world", "outdoor"} for map_def in resolved)


def parents_include_outdoor_override(
    note: dict,
    maps: list[dict],
    world_map: str | None,
    zone_slug: str,
) -> bool:
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    for tag in note_parent_maps(note):
        map_def = resolve_parent_map(tag, maps_by_name, world_map)
        if map_def is None:
            continue
        map_name = str(map_def.get("name") or "")
        if (zone_slug, map_name) in OUTDOOR_OVERRIDES:
            return True
    return False


def distance_to_bounds(x: float, z: float, bounds: list) -> float:
    (min_x, min_y), (max_x, max_y) = bounds
    y = -z
    dx = 0.0 if min_x <= x <= max_x else min(abs(x - min_x), abs(x - max_x))
    dy = 0.0 if min_y <= y <= max_y else min(abs(y - min_y), abs(y - max_y))
    return math.hypot(dx, dy)


def note_near_map(note: dict, map_def: dict, limit: float = INFER_NEAR_DISTANCE) -> bool:
    position = note.get("position")
    if not isinstance(position, list) or len(position) < 2:
        return False
    return distance_to_bounds(float(position[0]), float(position[1]), map_def["bounds"]) <= limit


def infer_destination_map(note: dict, maps: list[dict], zone_slug: str) -> dict | None:
    name = str(note.get("name") or "")
    lowered = name.lower()
    if outdoor_destination(name, zone_slug, maps) or re.search(
        r"(?:^|_)(?:palace_to_city|to_city|to_highlands|to_exterior|to_ground)(?:_|\.|$)",
        lowered,
    ):
        return None
    current_view = str(note.get("view") or "")
    parent_names = set()
    if current_view == "outdoor":
        maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
        for tag in note_parent_maps(note):
            resolved = resolve_parent_map(tag, maps_by_name, None)
            if resolved is not None:
                parent_names.add(str(resolved.get("name") or ""))
    ranked = []
    for map_def in maps:
        if map_def.get("hidden") is True:
            continue
        dest_view = view_for_map(map_def)
        map_name = str(map_def.get("name") or "")
        if current_view and dest_view == current_view:
            if not (
                current_view == "outdoor"
                and (zone_slug, map_name) in OUTDOOR_OVERRIDES
                and map_name not in parent_names
            ):
                continue
        score = score_map_def_for_note(name, map_def)
        if score <= 0:
            continue
        ranked.append((score, -extra_map_tokens(name, map_name), -map_area(map_def["bounds"]), map_def))
    if not ranked:
        return None
    nearby = [item for item in ranked if note_near_map(note, item[3])]
    ranked_best = max(item[0] for item in ranked)
    nearby_best = max((item[0] for item in nearby), default=0)
    pool = nearby if nearby and nearby_best >= ranked_best else ranked
    pool.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    best_score, best_extra = pool[0][0], pool[0][1]
    best = [item[3] for item in pool if item[0] == best_score and item[1] == best_extra]
    overrides = [
        map_def
        for map_def in best
        if (zone_slug, str(map_def.get("name") or "")) in OUTDOOR_OVERRIDES
    ]
    interiors = [map_def for map_def in best if map_def.get("role") == "interior"]
    chosen = smallest_map(overrides or interiors or best)
    if chosen is None:
        return None
    if not nearby and chosen.get("role") == "interior" and not note_near_map(note, chosen):
        note_tokens = token_set(name)
        map_tokens = set()
        for match_name in map_match_names(chosen):
            map_tokens |= token_set(match_name)
        distinctive = (note_tokens & map_tokens) - GENERIC_TOKENS
        distinctive = {token for token in distinctive if not token.isdigit()}
        if len(distinctive) < 1:
            return None
    return chosen


def infer_target_view(note: dict, maps: list[dict], zone_slug: str) -> str | None:
    name = str(note.get("name") or "")
    lowered = name.lower()
    if outdoor_destination(name, zone_slug, maps) or re.search(
        r"(?:^|_)(?:palace_to_city|to_city|to_highlands|to_exterior|to_ground)(?:_|\.|$)",
        lowered,
    ):
        return "outdoor"
    chosen = infer_destination_map(note, maps, zone_slug)
    if chosen is None:
        return None
    return view_for_map(chosen)


def outdoor_override_arrival(note: dict, dest_map: dict, notes: list[dict], maps: list[dict], world_map: str | None) -> list[float]:
    dest_name = str(dest_map.get("name") or "")
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    matches = []
    for other in notes:
        if other is note or other.get("type") not in {"maplink", "elevator"}:
            continue
        for tag in note_parent_maps(other):
            resolved = resolve_parent_map(tag, maps_by_name, world_map)
            if resolved is not None and str(resolved.get("name") or "") == dest_name:
                matches.append(other)
                break
    if matches:
        source_tokens = token_set(str(note.get("name") or "")) - GENERIC_TOKENS
        ranked = []
        for other in matches:
            other_tokens = token_set(str(other.get("name") or "")) - GENERIC_TOKENS
            overlap = len(source_tokens & other_tokens)
            same_type = 1 if other.get("type") == note.get("type") else 0
            if same_type == 0 or overlap <= 0:
                continue
            ranked.append((overlap, same_type, other))
        ranked.sort(key=lambda item: (item[0], item[1]), reverse=True)
        if ranked:
            position = ranked[0][2].get("position")
            if isinstance(position, list) and len(position) >= 2:
                return [float(position[0]), float(position[1])]
    (min_x, min_y), (max_x, max_y) = dest_map["bounds"]
    return [(float(min_x) + float(max_x)) / 2.0, -((float(min_y) + float(max_y)) / 2.0)]


def note_distance(left: dict, right: dict) -> float:
    left_pos = left.get("position") or [0, 0]
    right_pos = right.get("position") or [0, 0]
    return math.hypot(float(left_pos[0]) - float(right_pos[0]), float(left_pos[1]) - float(right_pos[1]))


def elevator_stem(note: dict) -> str:
    return str(note.get("name") or "").lower().removesuffix(".mpn").removeprefix("wnkdest_")


def pair_links(
    notes: list[dict],
    maps: list[dict] | None = None,
    world_map: str | None = None,
) -> dict[int, int]:
    partners: dict[int, int] = {}
    elevators = [index for index, note in enumerate(notes) if note.get("type") == "elevator"]
    for index in elevators:
        if index in partners:
            continue
        stem = elevator_stem(notes[index])
        best = None
        best_score = None
        for other_index in elevators:
            if other_index == index or other_index in partners:
                continue
            other_stem = elevator_stem(notes[other_index])
            left_faction = "imp" if "imp" in stem.split("_") else "rep" if "rep" in stem.split("_") else ""
            right_faction = "imp" if "imp" in other_stem.split("_") else "rep" if "rep" in other_stem.split("_") else ""
            if left_faction and right_faction and left_faction != right_faction:
                continue
            if other_stem == stem:
                score = 0
            elif other_stem.startswith(stem + "_") or stem.startswith(other_stem + "_"):
                score = abs(len(other_stem) - len(stem))
            elif stem.rsplit("_", 1)[0] == other_stem.rsplit("_", 1)[0] and {
                stem.rsplit("_", 1)[-1],
                other_stem.rsplit("_", 1)[-1],
            } <= {"lower", "upper", "surface", "garage", "lobby", "gh7", "landing", "zone"}:
                score = 4
            elif "shuttle" in stem and "shuttle" in other_stem:
                score = 10 + abs(len(other_stem) - len(stem))
            elif (
                stem.startswith("voss_orbital_")
                and other_stem == "voss_ka_" + stem.removeprefix("voss_orbital_")
            ) or (
                other_stem.startswith("voss_orbital_")
                and stem == "voss_ka_" + other_stem.removeprefix("voss_orbital_")
            ):
                score = 5
            else:
                continue
            if best_score is None or score < best_score:
                best = other_index
                best_score = score
        if best is not None:
            partners[index] = best
            partners[best] = index

    links = [
        index
        for index, note in enumerate(notes)
        if note.get("type") in {"maplink", "elevator"} and index not in partners
    ]
    candidates = []
    for left_i, left in enumerate(links):
        for right in links[left_i + 1 :]:
            distance = note_distance(notes[left], notes[right])
            if distance > PAIR_DISTANCE:
                continue
            same_name = str(notes[left].get("name") or "") == str(notes[right].get("name") or "")
            left_view = str(notes[left].get("view") or "")
            right_view = str(notes[right].get("view") or "")
            if same_name and (not left_view or not right_view or left_view == right_view):
                continue
            if same_name and re.search(
                r"(?:^|_)(?:to_ground|to_city|to_highlands|to_exterior|palace_to_city)(?:_|\.|$)",
                str(notes[left].get("name") or "").lower(),
            ):
                continue
            left_parents = set(note_parent_maps(notes[left]))
            right_parents = set(note_parent_maps(notes[right]))
            if left_parents and right_parents and left_parents == right_parents:
                continue
            if left_view and right_view and left_view == right_view:
                outdoor_parents = (
                    left_view == "outdoor"
                    and maps is not None
                    and parents_resolve_to_outdoor(notes[left], maps, world_map)
                    and parents_resolve_to_outdoor(notes[right], maps, world_map)
                )
                if not outdoor_parents:
                    continue
            dest_score = pair_destination_score(notes[left], notes[right])
            height_delta = note_height_delta(notes[left], notes[right])
            candidates.append((-dest_score, distance, height_delta, left, right))
    candidates.sort()
    for _dest, _distance, _height, left, right in candidates:
        if left in partners or right in partners:
            continue
        partners[left] = right
        partners[right] = left

    landing = {}
    orbital = {}
    for index, note in enumerate(notes):
        if index in partners or note.get("type") not in {"maplink", "elevator"}:
            continue
        name = str(note.get("name") or "").lower()
        landing_match = re.search(r"landing_zone_(\d+)", name)
        orbital_match = re.search(r"orbital_station_zone_(\d+)", name)
        if landing_match:
            landing.setdefault(landing_match.group(1), []).append(index)
        if orbital_match:
            orbital.setdefault(orbital_match.group(1), []).append(index)
    for zone_id, left_indexes in landing.items():
        right_indexes = [index for index in (orbital.get(zone_id) or []) if index not in partners]
        left_indexes = [index for index in left_indexes if index not in partners]
        for left in left_indexes:
            available = [index for index in right_indexes if index not in partners]
            if not available:
                break
            right = min(available, key=lambda index: note_distance(notes[left], notes[index]))
            partners[left] = right
            partners[right] = left
    leftover_landing = [
        index
        for indexes in landing.values()
        for index in indexes
        if index not in partners
    ]
    leftover_orbital = [
        index
        for indexes in orbital.values()
        for index in indexes
        if index not in partners
    ]
    for left in leftover_landing:
        available = [index for index in leftover_orbital if index not in partners]
        if not available:
            break
        right = min(available, key=lambda index: note_distance(notes[left], notes[index]))
        partners[left] = right
        partners[right] = left
    return partners


def assign_non_link_view(note: dict, maps: list[dict]) -> str:
    containing = containing_maps(note, maps)
    interiors = [map_def for map_def in containing if map_def.get("role") == "interior"]
    if interiors and not on_outdoor_surface(containing):
        host = smallest_map(interiors)
        return view_for_map(host) if host else "outdoor"
    if on_outdoor_surface(containing) or not containing:
        return "outdoor"
    host = smallest_map(containing)
    return view_for_map(host) if host else "outdoor"


def assign_link_view(
    note: dict,
    maps: list[dict],
    dest_view: str | None,
    partner_dest: str | None,
) -> str:
    if partner_dest:
        return partner_dest
    containing = containing_maps(note, maps)
    interiors = [map_def for map_def in containing if map_def.get("role") == "interior"]
    outdoor = on_outdoor_surface(containing)
    if dest_view == "outdoor":
        host = smallest_map(interiors)
        return view_for_map(host) if host else "outdoor"
    if dest_view and dest_view != "outdoor":
        if outdoor:
            return "outdoor"
        others = [map_def for map_def in interiors if view_for_map(map_def) != dest_view]
        host = smallest_map(others or interiors)
        return view_for_map(host) if host else "outdoor"
    if interiors and not outdoor:
        host = smallest_map(interiors)
        return view_for_map(host) if host else "outdoor"
    return "outdoor"


def find_arrival_note(notes: list[dict], target_view: str, source_note: dict) -> dict | None:
    source_view = str(source_note.get("view") or "outdoor")
    preferred = []
    fallback = []
    for note in notes:
        if note is source_note:
            continue
        if note.get("type") not in {"maplink", "elevator"}:
            continue
        if str(note.get("view") or "outdoor") != target_view:
            continue
        fallback.append(note)
        if str(note.get("target_view") or "") == source_view:
            preferred.append(note)
        elif str(note.get("_dest") or "") == source_view:
            preferred.append(note)
    pool = preferred or fallback
    if not pool:
        return None
    source_tokens = token_set(str(source_note.get("name") or ""))
    pool.sort(
        key=lambda note: (
            len(source_tokens & token_set(str(note.get("name") or ""))),
            1 if note.get("type") == source_note.get("type") else 0,
        ),
        reverse=True,
    )
    return pool[0]


def link_notes(notes: list[dict]) -> list[dict]:
    return [note for note in notes if note.get("type") in {"maplink", "elevator"}]


def incoming_links(notes: list[dict], view: str) -> list[dict]:
    return [
        note
        for note in link_notes(notes)
        if note.get("target_view") and str(note.get("target_view")) == view
    ]


def outgoing_links(notes: list[dict], view: str) -> list[dict]:
    return [
        note
        for note in link_notes(notes)
        if str(note.get("view") or "outdoor") == view and note.get("target_view")
    ]


def arrival_distance(link: dict, arrival: dict) -> float | None:
    target = link.get("target_position")
    position = arrival.get("position")
    if not isinstance(target, list) or not isinstance(position, list):
        return None
    if len(target) < 2 or len(position) < 2:
        return None
    return math.hypot(float(target[0]) - float(position[0]), float(target[1]) - float(position[1]))


def assign_return_target(note: dict, source: dict) -> None:
    source_view = str(source.get("view") or "outdoor")
    note["target_view"] = source_view
    source_position = source.get("position")
    if isinstance(source_position, list) and len(source_position) >= 2:
        note["target_position"] = [float(source_position[0]), float(source_position[1])]
    arrival = note.get("position")
    if isinstance(arrival, list) and len(arrival) >= 2 and not source.get("target_position"):
        source["target_position"] = [float(arrival[0]), float(arrival[1])]


def elevator_stems_match(left: dict, right: dict) -> bool:
    if left.get("type") != "elevator" or right.get("type") != "elevator":
        return False
    left_stem = elevator_stem(left)
    right_stem = elevator_stem(right)
    if not left_stem or not right_stem:
        return False
    if left_stem == right_stem:
        return True
    if left_stem.startswith(right_stem + "_") or right_stem.startswith(left_stem + "_"):
        return True
    left_base = left_stem.rsplit("_", 1)[0]
    right_base = right_stem.rsplit("_", 1)[0]
    return bool(left_base) and left_base == right_base and left_base != left_stem


def repair_unpaired_return_links(notes: list[dict]) -> list[str]:
    repaired = []
    changed = True
    while changed:
        changed = False
        for note in link_notes(notes):
            if note.get("target_view"):
                continue
            view = str(note.get("view") or "outdoor")
            if view == "outdoor":
                continue
            incoming = incoming_links(notes, view)
            if not incoming:
                continue
            matched = None
            best_distance = None
            view_notes = [
                other
                for other in link_notes(notes)
                if str(other.get("view") or "outdoor") == view
            ]
            for source in incoming:
                distance = arrival_distance(source, note)
                if distance is None or distance > RETURN_MATCH_DISTANCE:
                    continue
                closest = min(
                    view_notes,
                    key=lambda other: (
                        arrival_distance(source, other)
                        if arrival_distance(source, other) is not None
                        else 1e9
                    ),
                )
                if closest is not note:
                    continue
                if best_distance is None or distance < best_distance:
                    matched = source
                    best_distance = distance
            if matched is None:
                stem_matches = [source for source in incoming if elevator_stems_match(note, source)]
                if len(stem_matches) == 1:
                    matched = stem_matches[0]
            if matched is None:
                same_type = [source for source in incoming if source.get("type") == note.get("type")]
                pool = same_type or incoming
                sources = {str(source.get("view") or "outdoor") for source in pool}
                if len(sources) == 1:
                    candidate = min(pool, key=lambda source: note_distance(note, source))
                    note_tokens = token_set(str(note.get("name") or ""))
                    source_tokens = token_set(str(candidate.get("name") or ""))
                    arrival = arrival_distance(candidate, note)
                    if (note_tokens & source_tokens) - GENERIC_TOKENS or (
                        arrival is not None and arrival <= RETURN_MATCH_DISTANCE
                    ):
                        matched = candidate
            if matched is None:
                continue
            assign_return_target(note, matched)
            repaired.append(str(note.get("name") or ""))
            changed = True
    return repaired


def arrival_on_view(arrival: list, view: str, maps: list[dict] | None) -> bool:
    if not maps or view == "outdoor":
        return True
    hosts = [
        map_def
        for map_def in maps
        if map_def.get("interior") == view or map_def.get("name") == view
    ]
    if not hosts:
        return False
    return any(
        distance_to_bounds(float(arrival[0]), float(arrival[1]), map_def["bounds"]) <= 2.0
        for map_def in hosts
    )


def add_missing_return_links(notes: list[dict], maps: list[dict] | None = None) -> list[dict]:
    added = []
    existing = {
        (
            str(note.get("view") or "outdoor"),
            str(note.get("target_view") or ""),
            round(float(note["position"][0]), 4),
            round(float(note["position"][1]), 4),
        )
        for note in link_notes(notes)
        if isinstance(note.get("position"), list) and len(note.get("position")) >= 2
    }
    for source in list(link_notes(notes)):
        source_view = str(source.get("view") or "outdoor")
        target_view = str(source.get("target_view") or "")
        if not target_view or target_view == source_view or target_view == "outdoor":
            continue
        returns = outgoing_links(notes, target_view)
        if any(str(note.get("target_view") or "") == source_view for note in returns):
            continue
        arrival = source.get("target_position") or source.get("position")
        if not isinstance(arrival, list) or len(arrival) < 2:
            continue
        source_position = source.get("position")
        if not isinstance(source_position, list) or len(source_position) < 2:
            continue
        if not arrival_on_view(arrival, target_view, maps):
            hosts = [
                map_def
                for map_def in (maps or [])
                if map_def.get("interior") == target_view or map_def.get("name") == target_view
            ]
            if not hosts:
                continue
            host = smallest_map(hosts)
            if host is None:
                continue
            (min_x, min_y), (max_x, max_y) = host["bounds"]
            arrival = [(min_x + max_x) / 2.0, -((min_y + max_y) / 2.0)]
            if not arrival_on_view(arrival, target_view, maps):
                continue
        if source_view != "outdoor" and not arrival_on_view(source_position, source_view, maps):
            continue
        key = (
            target_view,
            source_view,
            round(float(arrival[0]), 4),
            round(float(arrival[1]), 4),
        )
        if key in existing:
            continue
        angle = float(source.get("angle") or 0.0) + 180.0
        if angle > 180.0:
            angle -= 360.0
        reverse = {
            "name": f"return_{source.get('name') or 'maplink'}",
            "type": source.get("type") or "maplink",
            "position": [float(arrival[0]), float(arrival[1])],
            "angle": angle,
            "view": target_view,
            "target_view": source_view,
            "target_position": [float(source_position[0]), float(source_position[1])],
        }
        notes.append(reverse)
        added.append(reverse)
        existing.add(key)
        if not source.get("target_position"):
            source["target_position"] = [float(arrival[0]), float(arrival[1])]
    return added


class InteriorRaster:
    def __init__(self, map_def: dict, zone_dir: Path):
        image_name = str(map_def.get("image") or f"maps/{map_def.get('name')}.png")
        path = zone_dir / image_name
        self.alpha = np.array(Image.open(path).convert("RGBA").getchannel("A"))
        self.height, self.width = self.alpha.shape
        (self.min_x, self.min_y), (self.max_x, self.max_y) = map_def["bounds"]
        self.extent_x = max(self.max_x - self.min_x, 1e-9)
        self.extent_y = max(self.max_y - self.min_y, 1e-9)
        self.pixel_x = self.extent_x / max(self.width - 1, 1)
        self.pixel_y = self.extent_y / max(self.height - 1, 1)

    def sample(self, xs: np.ndarray, ys: np.ndarray, cutoff: int) -> np.ndarray:
        px = (xs - self.min_x) / self.extent_x * (self.width - 1)
        py = (self.max_y - ys) / self.extent_y * (self.height - 1)
        ix = np.rint(px).astype(np.int32)
        iy = np.rint(py).astype(np.int32)
        inside = (
            (xs >= self.min_x)
            & (xs <= self.max_x)
            & (ys >= self.min_y)
            & (ys <= self.max_y)
            & (ix >= 0)
            & (ix < self.width)
            & (iy >= 0)
            & (iy < self.height)
        )
        out = np.zeros(xs.shape, dtype=bool)
        if inside.any():
            out[inside] = self.alpha[iy[inside], ix[inside]] >= cutoff
        return out


def load_interior_rasters(maps: list[dict], zone_dir: Path) -> dict[str, InteriorRaster]:
    rasters: dict[str, InteriorRaster] = {}
    for map_def in maps:
        if map_def.get("role") != "interior" or not map_def.get("interior"):
            continue
        image_name = str(map_def.get("image") or f"maps/{map_def.get('name')}.png")
        path = zone_dir / image_name
        if path.is_file():
            rasters[str(map_def["name"])] = InteriorRaster(map_def, zone_dir)
    return rasters


def group_overlap_ratio(candidate: InteriorRaster, group: list[InteriorRaster], cutoff: int) -> float:
    if not group:
        return 0.0
    step = min(
        [candidate.pixel_x, candidate.pixel_y]
        + [raster.pixel_x for raster in group]
        + [raster.pixel_y for raster in group]
    )
    xs = np.arange(candidate.min_x, candidate.max_x + step * 0.5, step)
    ys = np.arange(candidate.min_y, candidate.max_y + step * 0.5, step)
    if xs.size > 1024:
        xs = np.linspace(candidate.min_x, candidate.max_x, 1024)
    if ys.size > 1024:
        ys = np.linspace(candidate.min_y, candidate.max_y, 1024)
    xx, yy = np.meshgrid(xs, ys)
    candidate_mask = candidate.sample(xx, yy, cutoff)
    candidate_count = int(candidate_mask.sum())
    if candidate_count == 0:
        return 0.0
    union = np.zeros(candidate_mask.shape, dtype=bool)
    for raster in group:
        union |= raster.sample(xx, yy, cutoff)
    return float((candidate_mask & union).sum()) / candidate_count


def interior_link_graph(notes: list[dict], interiors: dict[str, dict]) -> tuple[dict[str, set[str]], set[str]]:
    adj: dict[str, set[str]] = defaultdict(set)
    roots: set[str] = set()
    for note in notes:
        if note.get("type") not in {"maplink", "elevator"}:
            continue
        view = str(note.get("view") or "")
        target = str(note.get("target_view") or "")
        if not view or not target:
            continue
        if view == "outdoor" and target in interiors:
            roots.add(target)
        if target == "outdoor" and view in interiors:
            roots.add(view)
        if view in interiors and target in interiors and view != target:
            adj[view].add(target)
            adj[target].add(view)
    return adj, roots


def merge_low_overlap_interiors(
    maps: list[dict],
    notes: list[dict],
    zone_dir: Path,
) -> dict:
    interiors = {
        str(map_def["interior"]): map_def
        for map_def in maps
        if map_def.get("role") == "interior" and map_def.get("interior")
    }
    adj, roots = interior_link_graph(notes, interiors)
    level: dict[str, int] = {}
    parent: dict[str, str | None] = {}
    queue = deque()
    for root in roots:
        level[root] = 1
        parent[root] = None
        queue.append(root)
    while queue:
        current = queue.popleft()
        for nxt in adj[current]:
            if nxt not in level:
                level[nxt] = level[current] + 1
                parent[nxt] = current
                queue.append(nxt)

    rasters = load_interior_rasters(maps, zone_dir)
    maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
    maps_by_interior = {
        str(map_def["interior"]): map_def
        for map_def in maps
        if map_def.get("role") == "interior" and map_def.get("interior")
    }
    group_maps: dict[str, list[str]] = {root: [str(maps_by_interior[root]["name"])] for root in roots if root in maps_by_interior}
    interior_for_map = {
        str(map_def["name"]): str(map_def["interior"])
        for map_def in maps
        if map_def.get("role") == "interior" and map_def.get("interior")
    }
    remaining = [
        interior_id
        for interior_id, depth in level.items()
        if depth >= 2 and interior_id in maps_by_interior
    ]
    merged: list[dict] = []
    overlap_cache: dict[tuple[str, tuple[str, ...]], float] = {}

    def current_group_id(interior_id: str) -> str | None:
        map_def = maps_by_interior.get(interior_id)
        if map_def is None:
            return None
        return interior_for_map.get(str(map_def["name"]))

    def group_is_near(map_name: str, group_id: str) -> bool:
        candidate = maps_by_name.get(map_name)
        if candidate is None:
            return False
        for other_name in group_maps.get(group_id) or []:
            other = maps_by_name.get(other_name)
            if other is None:
                continue
            if bounds_touch_or_near(candidate["bounds"], other["bounds"], MERGE_NEAR_GAP):
                return True
        return False

    changed = True
    while changed and remaining:
        changed = False
        candidates = []
        for interior_id in remaining:
            neighbor_groups = []
            for neighbor in adj[interior_id]:
                neighbor_level = level.get(neighbor)
                neighbor_group = current_group_id(neighbor)
                if neighbor_group is None:
                    continue
                if neighbor_level == 1 or neighbor_group in group_maps:
                    if neighbor_group not in neighbor_groups:
                        neighbor_groups.append(neighbor_group)
            if not neighbor_groups:
                continue
            map_name = str(maps_by_interior[interior_id]["name"])
            candidate_raster = rasters.get(map_name)
            if candidate_raster is None:
                continue
            best = None
            for group_id in neighbor_groups:
                if not group_is_near(map_name, group_id):
                    continue
                group_names = tuple(sorted(group_maps.get(group_id) or []))
                cache_key = (map_name, group_names)
                if cache_key not in overlap_cache:
                    group_rasters = [rasters[name] for name in group_names if name in rasters]
                    overlap_cache[cache_key] = group_overlap_ratio(
                        candidate_raster,
                        group_rasters,
                        MERGE_ALPHA_CUTOFF,
                    )
                ratio = overlap_cache[cache_key]
                if ratio < MERGE_OVERLAP_THRESHOLD and (best is None or ratio < best[0]):
                    best = (ratio, group_id)
            if best is not None:
                candidates.append((best[0], interior_id, best[1]))
        candidates.sort()
        for ratio, interior_id, group_id in candidates:
            if interior_id not in remaining:
                continue
            map_name = str(maps_by_interior[interior_id]["name"])
            candidate_raster = rasters.get(map_name)
            if candidate_raster is None:
                continue
            group_names = tuple(sorted(group_maps.get(group_id) or []))
            cache_key = (map_name, group_names)
            if cache_key not in overlap_cache:
                group_rasters = [rasters[name] for name in group_names if name in rasters]
                overlap_cache[cache_key] = group_overlap_ratio(
                    candidate_raster,
                    group_rasters,
                    MERGE_ALPHA_CUTOFF,
                )
            ratio = overlap_cache[cache_key]
            if ratio >= MERGE_OVERLAP_THRESHOLD or not group_is_near(map_name, group_id):
                continue
            group_maps.setdefault(group_id, []).append(map_name)
            interior_for_map[map_name] = group_id
            remaining.remove(interior_id)
            merged.append(
                {
                    "map": map_name,
                    "from": interior_id,
                    "into": group_id,
                    "overlap": round(ratio, 4),
                }
            )
            changed = True

    remap = {}
    for map_def in maps:
        if map_def.get("role") != "interior" or not map_def.get("interior"):
            continue
        old_id = str(map_def["interior"])
        new_id = interior_for_map.get(str(map_def["name"]), old_id)
        if new_id != old_id:
            remap[old_id] = new_id
            map_def["interior"] = new_id

    if remap:
        for note in notes:
            view = str(note.get("view") or "")
            if view in remap:
                note["view"] = remap[view]
            target = str(note.get("target_view") or "")
            if target in remap:
                note["target_view"] = remap[target]

    removed_links = []
    kept_notes = []
    for note in notes:
        if (
            note.get("type") in {"maplink", "elevator"}
            and note.get("view")
            and note.get("view") == note.get("target_view")
            and note.get("view") != "outdoor"
        ):
            removed_links.append(note.get("name"))
            continue
        kept_notes.append(note)
    notes[:] = kept_notes
    return {
        "merged_interiors": merged,
        "removed_merged_links": removed_links,
    }


def clean_zone_data(zone_data: dict, mapnotes: list[dict], zone_dir: Path) -> tuple[dict, list[dict], dict]:
    world_map = zone_data.get("world_map") or None
    zone_slug = str(zone_data.get("zone_slug") or "")
    maps = []
    raw_maps = [dict(raw) for raw in zone_data.get("maps") or []]
    extent_threshold = outdoor_extent_threshold(raw_maps, world_map)
    for raw in raw_maps:
        map_def = dict(raw)
        role = classify_map_role(
            str(map_def.get("name") or ""),
            world_map,
            map_area(map_def["bounds"]),
            extent_threshold,
            zone_slug,
        )
        map_def["role"] = role
        map_def["interior"] = interior_id_for(str(map_def.get("name") or "")) if role == "interior" else None
        map_def.pop("level", None)
        maps.append(map_def)
    apply_display_names(maps, [], zone_slug, world_map)

    cleaned_notes = []
    for raw in mapnotes:
        note = dict(raw)
        note.pop("level", None)
        note.pop("target_level", None)
        cleaned_notes.append(note)

    attach_parent_maps(cleaned_notes, zone_slug)

    for note in cleaned_notes:
        parent_view = view_from_parent_maps(note, maps, world_map)
        if note.get("type") not in {"maplink", "elevator"}:
            note["view"] = parent_view or assign_non_link_view(note, maps)
            if note.get("type") == "quicktravel":
                note["view"] = quicktravel_view(note, maps, world_map, str(note.get("view") or "outdoor"))
            note.pop("target_view", None)
            note.pop("target_position", None)
            continue
        if parent_view:
            note["view"] = parent_view
        elif note.get("type") == "elevator":
            containing = containing_maps(note, maps)
            if "surface" in token_set(str(note.get("name") or "")) and on_outdoor_surface(containing):
                note["view"] = "outdoor"
            else:
                interiors = [map_def for map_def in containing if map_def.get("role") == "interior"]
                host = smallest_map(interiors or containing)
                note["view"] = view_for_map(host) if host else "outdoor"
        else:
            note["_dest"] = infer_target_view(note, maps, zone_slug)
            note["view"] = assign_link_view(note, maps, note.get("_dest"), None)

    partners = pair_links(cleaned_notes, maps, world_map)
    for index, note in enumerate(cleaned_notes):
        if note.get("type") not in {"maplink", "elevator"}:
            continue
        if note.get("view"):
            continue
        partner = cleaned_notes[partners[index]] if index in partners else None
        partner_dest = partner.get("_dest") if partner else None
        note["view"] = assign_link_view(note, maps, note.get("_dest"), partner_dest)

    unpaired = []
    for index, note in enumerate(cleaned_notes):
        if note.get("type") not in {"maplink", "elevator"}:
            continue
        partner = cleaned_notes[partners[index]] if index in partners else None
        target_view = None
        outdoor_pair = (
            partner is not None
            and note.get("view") == "outdoor"
            and partner.get("view") == "outdoor"
            and parents_resolve_to_outdoor(note, maps, world_map)
            and parents_resolve_to_outdoor(partner, maps, world_map)
            and (
                (
                    note.get("type") == "maplink"
                    and partner.get("type") == "maplink"
                )
                or (
                    note.get("type") == "elevator"
                    and partner.get("type") == "elevator"
                    and (
                        parents_include_outdoor_override(note, maps, world_map, zone_slug)
                        or parents_include_outdoor_override(partner, maps, world_map, zone_slug)
                    )
                    and note_distance(note, partner) > MERGE_NEAR_GAP
                )
            )
        )
        if partner is not None and partner.get("view") and (
            partner.get("view") != note.get("view") or outdoor_pair
        ):
            target_view = partner.get("view")
        else:
            if parents_include_unresolved_interior(note, maps, world_map):
                target_view = None
            else:
                target_view = note.get("_dest") or infer_target_view(note, maps, zone_slug)
        same_outdoor = target_view == "outdoor" and note.get("view") == "outdoor"
        dest_override = None
        if same_outdoor and not outdoor_pair:
            chosen = infer_destination_map(note, maps, zone_slug)
            parent_names = set()
            maps_by_name = {str(map_def.get("name") or ""): map_def for map_def in maps}
            for tag in note_parent_maps(note):
                resolved = resolve_parent_map(tag, maps_by_name, world_map)
                if resolved is not None:
                    parent_names.add(str(resolved.get("name") or ""))
            if (
                chosen is not None
                and (zone_slug, str(chosen.get("name") or "")) in OUTDOOR_OVERRIDES
                and str(chosen.get("name") or "") not in parent_names
            ):
                dest_override = chosen
        if not target_view or (
            target_view == note.get("view")
            and not outdoor_pair
            and dest_override is None
        ):
            unpaired.append(note.get("name"))
            note.pop("target_view", None)
            note.pop("target_position", None)
            continue
        note["target_view"] = target_view
        if dest_override is not None:
            note["target_position"] = outdoor_override_arrival(
                note, dest_override, cleaned_notes, maps, world_map
            )
            continue
        arrival = partner if partner is not None and partner.get("view") == target_view else None
        if arrival is None:
            arrival = find_arrival_note(cleaned_notes, target_view, note)
        if arrival is not None:
            note["target_position"] = arrival.get("position")
        else:
            note.pop("target_position", None)

    removed_transitions = []
    kept_notes = []
    for index, note in enumerate(cleaned_notes):
        partner = cleaned_notes[partners[index]] if index in partners else None
        if is_outdoor_region_transition(note, partner, maps, zone_slug) or nearby_outdoor_transition_partner(note, cleaned_notes):
            removed_transitions.append(note.get("name"))
            continue
        kept_notes.append(note)
    cleaned_notes = kept_notes
    unpaired = [name for name in unpaired if name not in set(removed_transitions)]

    removed_hidden_taxi = []
    kept_notes = []
    for note in cleaned_notes:
        if is_unpaired_hidden_taxi_link(note):
            removed_hidden_taxi.append(note.get("name"))
            continue
        kept_notes.append(note)
    cleaned_notes = kept_notes
    unpaired = [name for name in unpaired if name not in set(removed_hidden_taxi)]

    merge_report = merge_low_overlap_interiors(maps, cleaned_notes, zone_dir)
    removed_merged = set(merge_report.get("removed_merged_links") or [])
    unpaired = [name for name in unpaired if name not in removed_merged]

    repaired_returns = repair_unpaired_return_links(cleaned_notes)
    added_returns = add_missing_return_links(cleaned_notes, maps)
    repaired_returns.extend(repair_unpaired_return_links(cleaned_notes))
    unpaired = [
        str(note.get("name") or "")
        for note in cleaned_notes
        if note.get("type") in {"maplink", "elevator"} and not note.get("target_view")
    ]

    apply_display_names(maps, cleaned_notes, zone_slug, world_map)

    for note in cleaned_notes:
        note.pop("_dest", None)
        note.pop("parent_maps", None)
        note.pop("_height", None)

    chain_candidates = []
    interiors = [map_def for map_def in maps if map_def.get("role") == "interior"]
    for index, left in enumerate(interiors):
        for right in interiors[index + 1 :]:
            overlap = bounds_overlap_ratio(left["bounds"], right["bounds"])
            if overlap > 0.35:
                continue
            if not bounds_touch_or_near(left["bounds"], right["bounds"]):
                continue
            linked = any(
                note.get("type") in {"maplink", "elevator"}
                and (
                    (note.get("view") == left.get("interior") and note.get("target_view") == right.get("interior"))
                    or (note.get("view") == right.get("interior") and note.get("target_view") == left.get("interior"))
                )
                for note in cleaned_notes
            )
            if linked or overlap <= 0.15:
                chain_candidates.append(
                    {
                        "maps": [left["name"], right["name"]],
                        "overlap": round(overlap, 3),
                    }
                )

    region_threshold = zone_data.get("region_zoom_threshold", 0)
    cleaned_zone = {
        "zone_name": zone_data.get("zone_name"),
        "zone_slug": zone_data.get("zone_slug"),
        "region_zoom_threshold": region_threshold,
        "link_zoom_threshold": zone_data.get("link_zoom_threshold", region_threshold),
        "world_map": world_map,
        "maps": maps,
    }
    if zone_data.get("world_map_underlay") is True:
        cleaned_zone["world_map_underlay"] = True
    if "default_zoom" in zone_data:
        cleaned_zone["default_zoom"] = zone_data["default_zoom"]

    report = {
        "zone": cleaned_zone["zone_slug"],
        "world": sum(1 for map_def in maps if map_def["role"] == "world"),
        "outdoor": sum(1 for map_def in maps if map_def["role"] == "outdoor"),
        "interior": sum(1 for map_def in maps if map_def["role"] == "interior"),
        "unpaired_links": unpaired,
        "removed_outdoor_transitions": removed_transitions,
        "removed_hidden_taxi_links": removed_hidden_taxi,
        "merged_interiors": merge_report.get("merged_interiors") or [],
        "removed_merged_links": merge_report.get("removed_merged_links") or [],
        "repaired_return_links": repaired_returns,
        "added_return_links": [
            {
                "name": note.get("name"),
                "view": note.get("view"),
                "target_view": note.get("target_view"),
            }
            for note in added_returns
        ],
        "chain_candidates": chain_candidates,
    }
    return cleaned_zone, cleaned_notes, report


def clean_zone_dir(zone_dir: Path) -> dict:
    zone_path = zone_dir / "zone.json"
    notes_path = zone_dir / "mapnotes.json"
    zone_data = json.loads(zone_path.read_text(encoding="utf-8"))
    mapnotes = json.loads(notes_path.read_text(encoding="utf-8")) if notes_path.is_file() else []
    if not isinstance(mapnotes, list):
        mapnotes = []
    zone_slug = str(zone_data.get("zone_slug") or zone_dir.name)
    mapnotes = restore_raw_link_notes(mapnotes, zone_slug)
    mapnotes = [
        note
        for note in mapnotes
        if not str(note.get("name") or "").startswith("return_")
    ]
    mapnotes = import_taxi_notes(mapnotes, zone_slug)
    cleaned_zone, cleaned_notes, report = clean_zone_data(zone_data, mapnotes, zone_dir)
    zone_path.write_text(format_json_compact_numeric_arrays(cleaned_zone), encoding="utf-8")
    if notes_path.is_file() or cleaned_notes:
        notes_path.write_text(format_json_compact_numeric_arrays(cleaned_notes), encoding="utf-8")
    return report


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Clean zone assets into world/outdoor/interior views.")
    parser.add_argument("--assets-root", type=Path, default=ASSETS)
    parser.add_argument("--zone", action="append", default=[])
    parser.add_argument("--report", type=Path, default=ROOT / "cleanup_report.json")
    return parser


def main() -> int:
    args = build_parser().parse_args()
    reports = []
    zone_dirs = sorted(path for path in args.assets_root.iterdir() if (path / "zone.json").is_file())
    if args.zone:
        wanted = set(args.zone)
        zone_dirs = [path for path in zone_dirs if path.name in wanted]
    for zone_dir in zone_dirs:
        report = clean_zone_dir(zone_dir)
        reports.append(report)
        print(
            f"{zone_dir.name}: world={report['world']} outdoor={report['outdoor']} "
            f"interior={report['interior']} unpaired={len(report['unpaired_links'])} "
            f"removed_transitions={len(report.get('removed_outdoor_transitions') or [])} "
            f"removed_hidden_taxi={len(report.get('removed_hidden_taxi_links') or [])} "
            f"merged={len(report.get('merged_interiors') or [])} "
            f"removed_merged_links={len(report.get('removed_merged_links') or [])}"
        )
    args.report.write_text(json.dumps(reports, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
