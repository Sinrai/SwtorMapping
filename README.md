# SWTOR Mapping

Web-based interactive map project for *Star Wars: The Old Republic* using Leaflet.

The viewer opens on a galaxy map. Clicking a planet opens its zone, and the galaxy icon in the bottom left of a zone returns to the galaxy map. Planets with an Imperial and a Republic zone (Balmorra, Taris) ask which one to open. Dantooine opens Crash Site Outpost.

Each zone uses a zone-based basemap system:
- world map view when zoomed out
- outdoor region patchwork when zoomed in
- isolated interior views opened through maplinks and elevators

Each zone opens at `default_zoom`, chosen so the world map fits in view. The world map stays up for two zoom levels above that. Then the outdoor region maps replace the world map, and one zoom level later maplinks and elevators appear. For a zone that opens at zoom `0`, that sequence is `0`, `2`, and `3`. Large world maps can use zoom `-1` so the full map stays visible. Interior maps stay hidden on the outdoor patchwork. Clicking an entrance opens only that interior. The matching exit returns to the outdoor map, or to another interior when the link points there. Maplink arrows keep the current window extent and zoom. Elevators do the same when the arrival point is already in view, and recenter on the arrival point at the same zoom when the elevator travels outside the current window.

Korriban uses `map_korriban_main` as both the world map and the zoomed-in outdoor map. Korriban opens at zoom `3` and shows maplinks and elevators at zoom `4`. Hutta uses `area_hutta_main_hutta_main` the same way. Hutta opens at zoom `2` and shows maplinks and elevators at zoom `3`. Ord Mantell, Tython, and Dromund Kaas keep the world map behind the outdoor region maps when zoomed in, because those regions cover only the villages, temples, cities, and outposts. Set `world_map_underlay` to `true` in a zone's `zone.json` to keep the world map visible under the outdoor patchwork.

Content markers are loaded from per-zone layer data and rendered above the basemap, with optional labels, popups, media, and links.

The home button under the zoom controls returns to the world map at the default zoom, with the full map in view. The scroll wheel changes zoom by 1 level in every browser. The Layers button in the top right filters the map. Imperial and Republic hide faction-tagged POIs and quicktravel points; shared POIs stay visible while either faction is on. Single-faction maps hide those two checkboxes and keep every POI visible: Tython, Ord Mantell, Coruscant, Republic Balmorra, Republic Taris, Korriban, Hutta, Dromund Kaas, Imperial Balmorra, and Imperial Taris. Those maps use only that faction’s glow. Elite Targets, Beastmaster, Loremaster, and Venture Targets toggle those content layers. Each of those layers uses its own marker color. Normal, Classic Venture, and Expert Venture switch which POIs appear. Normal quicktravel points stay visible in every mode and still follow the Republic and Imperial filters. Venture quicktravel points appear in Classic Venture and Expert Venture. Markers use a filled dot in the layer color, with a charcoal border, a soft shadow, and a faction glow underneath. Rings use the same border and shadow. Every glow is two stacked blurs in the faction color, the back one slightly larger. Imperial glow is soft red, Republic glow is blue, and a shared glow is half of each. Imperial and Republic glows are slightly faded in the center to match the blended middle of a shared glow. Shared markers, and Imperial plus Republic markers at the same coordinates, use a split glow while both factions are selected. With only Imperial or only Republic selected, those markers use that faction’s glow. Single-faction maps always use the planet faction glow. When a target belongs to two or more layers, the dot or maplink circle is divided into equal sections, one for each layer color. Interior POIs appear as a filled dot on the entrance maplink while maplinks are hidden, switch to a circle around that maplink when maplinks are shown, and appear at their real position inside the interior. Inside an interior, a POI on another floor, in another interior, or outdoors appears as a circle around the maplink that leads toward that POI, including the exit back to the outside.

The overview image is chosen by the `world_map` field in each zone's `zone.json`. Set `world_map` to `null` when a zone has no world map; the viewer then stays on the outdoor patchwork.

Each map has a `role` of `world`, `outdoor`, or `interior`. Interior maps also store an `interior` id. Maps and maplinks store the in-game `display_name` from the world map string table. Maplinks and elevators store `view` and `target_view`, plus an optional `target_position`. Cleanup places each link on the map named by the original `ParentMapTag`, then pairs nearby opposite links to set the destination. Pairing prefers the opposite link whose map name matches the destination, so stacked floors keep their own doors. If a reverse link is present but unpaired, cleanup points it back at the map the entrance came from. If a map can be entered and has no working way back, cleanup adds that return link. A rebuild removes previously added return links and creates them again from the current connections. Destination guesses use the in-game map name when the file name does not match, stay on nearby maps when a closer match exists, and leave links unpaired when the interior map is missing from the zone. Outdoor-to-outdoor maplink transitions are removed, including `no_minimap` hub borders. Paired outdoor elevators stay and open the outdoor surface when they travel between outdoor maps. Unpaired hidden taxi maplinks are removed. Interior entrances stay, including hidden interior doors that still open a map. Level 2+ interiors merge into the linked level-1 interior when the maps sit within 2 map units of each other and overlapping non-transparent pixels cover less than 5% of the deeper map; links between those merged maps are removed. Far elevator or shuttle connections stay separate. Planetary taxi terminals are imported as normal quicktravel points with their in-game names.

The cleanup script marks exact hub maps such as `map_hub2` or `map_hub1_imperial` as outdoor. Other maps stay outdoor only when their extent is much larger than the zone's typical interiors. Smaller leftover maps become interiors. Maps accepted in `outdoor_review.json` stay outdoor even when the name or extent rules would mark them as interiors. Link matching uses the original Jedipedia `ParentMapTag` for the map a note belongs to.

## Galaxy map

`assets/galaxy/galaxy.json` holds the background layers and the planets. Coordinates are pixels of the in-game galaxy map, with x to the right and y down.

Each planet has:
- `position`: `[x, y]`
- `label`: side of the planet the name sits on: `top`, `bottom`, `left`, `right`, or `top-right`
- `icon`: image in `assets/galaxy/planets`
- `zones`: zone slugs the planet opens. More than one zone shows a chooser with each zone's `name`.
- `hidden`: `true` keeps the planet off the map

Planets without a zone are stored as hidden. To add one, create its zone assets, add `{"slug": "...", "name": "..."}` to `zones`, and set `hidden` to `false`.

## Run

```bash
python server.py
```

- Galaxy map: http://127.0.0.1:8001/
- Viewer: http://127.0.0.1:8001/?zone=korriban
- Editor: http://127.0.0.1:8001/editor.html?zone=korriban
- Outdoor review: http://127.0.0.1:8001/review.html

The editor can remove regions and mapnotes, assign map roles and interiors, merge or split interiors, set link views and targets, choose the world map, set zoom thresholds, and set the default zoom. Delete removes the current selection, and Ctrl+Z undoes the last edit. Saving writes `zone.json` and `mapnotes.json`. Removed regions stay on disk as PNG files.

The outdoor review page lists candidate maps that may belong on the outdoor surface. Before shows the current outdoor patchwork. After adds the selected candidate, and optionally maps already accepted in that zone. Accept and Reject save to `outdoor_review.json`. Space swaps before and after. Pending maps are the ones still waiting for a decision.

`python -m http.server` can still serve the viewer, but the editor and outdoor review need `server.py` to save.

To rebuild the first-pass world/outdoor/interior assignments for existing assets:

```bash
python clean_zones.py
```

Cleanup restores missing maplinks and elevators from `raw_jedipedia` before pairing, so a rebuild can merge interiors again after those connecting links were removed.

## URL Attributes

- `zone`
  - Selects the zone slug to load.
  - Default: the galaxy map in the viewer, `korriban` in the editor
- `zoom`
  - Sets initial zoom level.
  - Overrides the zone `default_zoom` value when present.
- `debug`
  - `1` enables zoom debug display and coordinates on mapnotes.
- `imperial`, `republic`
  - `1` or `0`. Sets the default faction checkboxes.
  - Default: both on
  - Ignored on single-faction maps, which keep both factions visible
- `elite`, `beastmaster`, `loremaster`, `venture`
  - `1` or `0`. Sets the default content-layer checkboxes.
  - Default: all off
- `mode`
  - `normal`, `classic`, or `expert`. Also accepts `classic_venture` and `expert_venture`.
  - Default: `normal`

URL values are defaults only. The Layers panel can override them after the map loads.

Example: `?zone=hoth&imperial=1&republic=0&venture=1&mode=expert`
