# SWTOR Mapping

Web-based interactive map project for *Star Wars: The Old Republic* using Leaflet.

The map uses a zone-based basemap system:
- world map view when zoomed out
- regional map view when zoomed in
- level switching for stacked/interior regions

Content markers are loaded from per-zone layer data and rendered above the basemap, with optional labels, popups, media, and links.

The overview image is chosen by the `world_map` field in each zone's `zone.json`. Set `world_map` to `null` when a zone has no world map; the viewer then stays on the combined regional maps. Korriban has no world map, so `map_korriban_main` is a normal region.

## Run

```bash
python server.py
```

- Viewer: http://127.0.0.1:8001/?zone=korriban
- Editor: http://127.0.0.1:8001/editor.html?zone=korriban

The editor can remove regions and mapnotes, set layer and draw order, choose the world map, set the default zoom, toggle whether the world map stays on or follows viewer zoom behavior, and set mapnote layers plus maplink/elevator destination layers. Delete removes the current selection, and Ctrl+Z undoes the last edit. Saving writes `zone.json` and `mapnotes.json`. Removed regions stay on disk as PNG files.

`python -m http.server` can still serve the viewer, but the editor needs `server.py` to save.

## URL Attributes

- `zone`
  - Selects the zone slug to load.
  - Default: `ryloth` in the viewer, `korriban` in the editor
- `zoom`
  - Sets initial zoom level.
  - Overrides the zone `default_zoom` value when present.
- `level`
  - Sets initial selected level (if available in the zone).
- `debug`
  - `1` enables zoom debug display and coordinates on mapnotes.
