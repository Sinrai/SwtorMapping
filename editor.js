const map = L.map("map", {
  crs: L.CRS.Simple,
  zoomControl: false
});
L.control.zoom({ position: "bottomright" }).addTo(map);
map.createPane("contentPane");
map.getPane("contentPane").style.zIndex = 650;

const MAPNOTE_ICON_MAX = 32;
const urlParams = new URLSearchParams(window.location.search);

const state = {
  zones: [],
  zoneSlug: urlParams.get("zone") || "korriban",
  zoneData: null,
  mapnotes: [],
  originalZoneText: "",
  originalMapnotesText: "",
  activeTab: "regions",
  filter: "",
  selected: null,
  activeLevel: 0,
  worldMapDisplay: "always",
  overlays: [],
  mapnoteMarkers: [],
  highlight: null,
  dirty: false,
  levelControl: null,
  undoStack: [],
  savedSnapshot: ""
};

function toLeafletBounds(bounds) {
  const [[minX, minY], [maxX, maxY]] = bounds;
  return L.latLngBounds(L.latLng(minY, minX), L.latLng(maxY, maxX));
}

function mapnotePositionToLatLng(position) {
  return L.latLng(-Number(position[1]), Number(position[0]));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setStatus(message) {
  document.getElementById("statusText").textContent = message;
}

function currentSnapshot() {
  return JSON.stringify({
    zoneData: state.zoneData,
    mapnotes: state.mapnotes
  });
}

function readDefaultZoomInput() {
  const raw = document.getElementById("defaultZoomInput").value.trim();
  if (raw === "") {
    return { empty: true, value: null };
  }
  const value = Number(raw);
  return { empty: false, value: Number.isFinite(value) ? value : null };
}

function pendingZoneSettingsDiffer() {
  if (!state.zoneData) {
    return false;
  }
  const worldMap = document.getElementById("worldMapSelect").value || null;
  if ((state.zoneData.world_map || null) !== worldMap) {
    return true;
  }
  const threshold = Number(document.getElementById("zoomThresholdInput").value);
  if (Number.isFinite(threshold) && Number(state.zoneData.region_zoom_threshold ?? 0) !== threshold) {
    return true;
  }
  const defaultZoom = readDefaultZoomInput();
  const currentDefault = Number(state.zoneData.default_zoom);
  if (defaultZoom.empty) {
    return Number.isFinite(currentDefault);
  }
  return defaultZoom.value !== null && currentDefault !== defaultZoom.value;
}

function applyZoneSettingsFromInputs() {
  if (!state.zoneData) {
    return;
  }
  state.zoneData.world_map = document.getElementById("worldMapSelect").value || null;
  const threshold = Number(document.getElementById("zoomThresholdInput").value);
  if (Number.isFinite(threshold)) {
    state.zoneData.region_zoom_threshold = threshold;
  }
  const defaultZoom = readDefaultZoomInput();
  if (defaultZoom.empty) {
    delete state.zoneData.default_zoom;
  } else if (defaultZoom.value !== null) {
    state.zoneData.default_zoom = defaultZoom.value;
  }
}

function refreshDirtyState() {
  state.dirty = currentSnapshot() !== state.savedSnapshot || pendingZoneSettingsDiffer();
  document.getElementById("saveBtn").disabled = !state.dirty;
  setStatus(state.dirty ? "Unsaved changes" : `${currentMaps().length} regions, ${state.mapnotes.length} mapnotes`);
}

function markDirty() {
  refreshDirtyState();
}

function pushUndo() {
  if (!state.zoneData) {
    return;
  }
  state.undoStack.push({
    zoneData: structuredClone(state.zoneData),
    mapnotes: structuredClone(state.mapnotes),
    selected: state.selected ? { ...state.selected } : null,
    activeLevel: state.activeLevel
  });
  if (state.undoStack.length > 100) {
    state.undoStack.shift();
  }
}

function restoreEditorView() {
  renderZoneSettings();
  renderList();
  renderInspector();
  renderMap();
  refreshDirtyState();
}

function undoLastChange() {
  const previous = state.undoStack.pop();
  if (!previous) {
    setStatus("Nothing to undo");
    return;
  }
  state.zoneData = previous.zoneData;
  state.mapnotes = previous.mapnotes;
  state.selected = previous.selected;
  state.activeLevel = previous.activeLevel;
  restoreEditorView();
}

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function removeSelectedItem() {
  if (!state.selected || !state.zoneData) {
    return;
  }
  if (state.selected.kind === "region") {
    const mapDef = currentMaps()[state.selected.index];
    if (!mapDef) {
      return;
    }
    pushUndo();
    if (state.zoneData.world_map === mapDef.name) {
      state.zoneData.world_map = null;
    }
    state.zoneData.maps.splice(state.selected.index, 1);
  } else {
    if (!state.mapnotes[state.selected.index]) {
      return;
    }
    pushUndo();
    state.mapnotes.splice(state.selected.index, 1);
  }
  state.selected = null;
  restoreEditorView();
}

function currentMaps() {
  return Array.isArray(state.zoneData?.maps) ? state.zoneData.maps : [];
}

function availableLevels() {
  const levels = new Set();
  for (const mapDef of currentMaps()) {
    if (mapDef.name === state.zoneData.world_map) {
      continue;
    }
    levels.add(Number(mapDef.level || 0));
  }
  for (const note of state.mapnotes) {
    levels.add(Number(note.level || 0));
    if (Number.isFinite(Number(note.target_level))) {
      levels.add(Number(note.target_level));
    }
  }
  if (levels.size === 0) {
    levels.add(0);
  }
  return Array.from(levels).sort((a, b) => a - b);
}

function createMapnoteIcon(type, angleDeg, selected) {
  const src = `assets/map_general/${type}.png`;
  const box = MAPNOTE_ICON_MAX;
  return L.divIcon({
    className: `mapnote-icon${selected ? " is-selected" : ""}`,
    html: `<div class="mapnote-icon-inner" style="width:${box}px;height:${box}px;"><img src="${escapeHtml(src)}" alt="" class="mapnote-icon-img" style="transform: rotate(${Number(angleDeg) || 0}deg);" /></div>`,
    iconSize: [box, box],
    iconAnchor: [box / 2, box / 2]
  });
}

function clearMapLayers() {
  for (const overlay of state.overlays) {
    map.removeLayer(overlay.layer);
  }
  for (const entry of state.mapnoteMarkers) {
    map.removeLayer(entry.marker);
  }
  if (state.highlight) {
    map.removeLayer(state.highlight);
    state.highlight = null;
  }
  state.overlays = [];
  state.mapnoteMarkers = [];
}

function hasWorldMap() {
  return Boolean(state.zoneData?.world_map);
}

function inViewerWorldMode() {
  if (!hasWorldMap() || state.worldMapDisplay !== "viewer" || !state.zoneData) {
    return false;
  }
  return map.getZoom() <= Number(state.zoneData.region_zoom_threshold ?? 0);
}

function setLayerVisible(layer, shouldShow) {
  if (shouldShow) {
    if (!map.hasLayer(layer)) {
      layer.addTo(map);
    }
  } else if (map.hasLayer(layer)) {
    map.removeLayer(layer);
  }
}

function updateEditorVisibility() {
  const viewerWorldMode = inViewerWorldMode();
  const alwaysOn = hasWorldMap() && state.worldMapDisplay === "always";
  const followViewer = hasWorldMap() && state.worldMapDisplay === "viewer";

  for (const overlay of state.overlays) {
    const level = Number(overlay.mapDef.level || 0);
    let shouldShow;
    if (overlay.isWorld) {
      shouldShow = alwaysOn || viewerWorldMode;
      overlay.layer.setOpacity(alwaysOn && !viewerWorldMode ? 0.45 : 1);
    } else if (followViewer) {
      shouldShow = !viewerWorldMode && level === state.activeLevel;
    } else {
      shouldShow = level === state.activeLevel;
    }
    setLayerVisible(overlay.layer, shouldShow);
  }

  for (const entry of state.mapnoteMarkers) {
    const note = state.mapnotes[entry.index];
    if (!note) {
      setLayerVisible(entry.marker, false);
      continue;
    }
    const level = Number(note.level || 0);
    let shouldShow;
    if (state.worldMapDisplay === "viewer" && viewerWorldMode) {
      shouldShow = String(note.type || "") === "quicktravel";
    } else {
      shouldShow = level === state.activeLevel;
    }
    setLayerVisible(entry.marker, shouldShow);
  }

  if (state.levelControl) {
    const container = state.levelControl.getContainer();
    if (container) {
      container.style.display = viewerWorldMode ? "none" : "";
    }
  }
}

function renderMap() {
  clearMapLayers();
  if (!state.zoneData) {
    return;
  }

  const worldMapName = state.zoneData.world_map || "";
  let combinedBounds = null;

  for (const mapDef of currentMaps()) {
    const isWorld = worldMapName && mapDef.name === worldMapName;
    const bounds = toLeafletBounds(mapDef.bounds);
    const imageUrl = `assets/${state.zoneSlug}/${String(mapDef.image || "").replace(/^\/+/, "")}`;
    const overlay = L.imageOverlay(imageUrl, bounds, {
      opacity: 1,
      interactive: false
    });
    overlay.setZIndex(isWorld ? 200 : 1000 + Number(mapDef.draw_priority || 0));
    state.overlays.push({ mapDef, layer: overlay, bounds, isWorld });

    if (!combinedBounds) {
      combinedBounds = L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast());
    } else {
      combinedBounds.extend(bounds);
    }
  }

  state.mapnotes.forEach((note, index) => {
    if (!Array.isArray(note.position) || note.position.length < 2) {
      return;
    }
    const selected = state.selected?.kind === "mapnote" && state.selected.index === index;
    const marker = L.marker(mapnotePositionToLatLng(note.position), {
      icon: createMapnoteIcon(note.type || "maplink", note.angle, selected),
      pane: "contentPane"
    });
    marker.on("click", (event) => {
      L.DomEvent.stopPropagation(event);
      selectItem("mapnote", index);
    });
    state.mapnoteMarkers.push({ index, marker });
  });

  if (combinedBounds && !map._loadedOnce) {
    map.fitBounds(combinedBounds, { padding: [20, 20] });
    map.setMaxBounds(combinedBounds.pad(0.5));
    const defaultZoom = Number(state.zoneData.default_zoom);
    if (Number.isFinite(defaultZoom)) {
      map.setZoom(defaultZoom);
    }
    map._loadedOnce = true;
  }

  updateEditorVisibility();
  updateHighlight();
  updateLevelControl();
  updateEditorVisibility();
}

function updateHighlight() {
  if (state.highlight) {
    map.removeLayer(state.highlight);
    state.highlight = null;
  }
  if (state.selected?.kind !== "region") {
    return;
  }
  const mapDef = currentMaps()[state.selected.index];
  if (!mapDef) {
    return;
  }
  state.highlight = L.rectangle(toLeafletBounds(mapDef.bounds), {
    color: "#f1c40f",
    weight: 2,
    fill: false,
    className: "region-highlight"
  }).addTo(map);
}

function updateLevelControl() {
  if (state.levelControl) {
    map.removeControl(state.levelControl);
    state.levelControl = null;
  }
  const levels = availableLevels();
  if (!levels.includes(state.activeLevel)) {
    state.activeLevel = levels.includes(0) ? 0 : levels[0];
  }

  const LevelControl = L.Control.extend({
    options: { position: "topleft" },
    onAdd() {
      const container = L.DomUtil.create("div", "level-switcher");
      container.id = "editorLevelControl";
      const rows = [...levels]
        .sort((a, b) => b - a)
        .map((level) => {
          const activeClass = level === state.activeLevel ? "is-active" : "";
          return `<button type="button" class="level-btn ${activeClass}" data-level="${level}">${level}</button>`;
        })
        .join("");
      container.innerHTML = `<div class="level-switcher-panel">${rows}</div>`;
      L.DomEvent.disableClickPropagation(container);
      container.querySelectorAll(".level-btn").forEach((button) => {
        button.addEventListener("click", () => {
          state.activeLevel = Number(button.dataset.level);
          renderMap();
          renderList();
        });
      });
      return container;
    }
  });
  state.levelControl = new LevelControl();
  map.addControl(state.levelControl);
}

function matchesFilter(text) {
  const filter = state.filter.trim().toLowerCase();
  return !filter || String(text).toLowerCase().includes(filter);
}

function renderList() {
  const list = document.getElementById("itemList");
  if (state.activeTab === "regions") {
    const rows = currentMaps()
      .map((mapDef, index) => ({ mapDef, index }))
      .filter(({ mapDef }) => matchesFilter(mapDef.name))
      .map(({ mapDef, index }) => {
        const selected = state.selected?.kind === "region" && state.selected.index === index;
        const world = mapDef.name === state.zoneData.world_map ? " · world map" : "";
        return `
          <button type="button" class="item-row${selected ? " is-selected" : ""}" data-kind="region" data-index="${index}">
            <span class="item-name">${escapeHtml(mapDef.name)}</span>
            <span class="item-meta">layer ${Number(mapDef.level || 0)} · draw ${Number(mapDef.draw_priority || 0)}${world}</span>
          </button>
        `;
      })
      .join("");
    list.innerHTML = rows || `<div class="item-row"><span class="item-meta">No regions</span></div>`;
  } else {
    const rows = state.mapnotes
      .map((note, index) => ({ note, index }))
      .filter(({ note }) => matchesFilter(`${note.display_name || ""} ${note.name || ""} ${note.type || ""} ${note.faction || ""}`))
      .map(({ note, index }) => {
        const selected = state.selected?.kind === "mapnote" && state.selected.index === index;
        const target = Number.isFinite(Number(note.target_level))
          ? ` · to ${Number(note.target_level)}`
          : "";
        const faction = note.faction ? ` · ${note.faction}` : "";
        const venture = note.venture === true ? " · venture" : "";
        return `
          <button type="button" class="item-row${selected ? " is-selected" : ""}" data-kind="mapnote" data-index="${index}">
            <span class="item-name">${escapeHtml(note.display_name || note.name || "Mapnote")}</span>
            <span class="item-meta">${escapeHtml(note.type || "maplink")} · layer ${Number(note.level || 0)}${target}${escapeHtml(faction)}${venture}</span>
          </button>
        `;
      })
      .join("");
    list.innerHTML = rows || `<div class="item-row"><span class="item-meta">No mapnotes</span></div>`;
  }

  list.querySelectorAll(".item-row[data-kind]").forEach((row) => {
    row.addEventListener("click", () => {
      selectItem(row.dataset.kind, Number(row.dataset.index));
    });
  });
}

function levelOptions(selectedValue, includeBlank) {
  const levels = availableLevels();
  const selected = selectedValue === "" || selectedValue === null || selectedValue === undefined
    ? ""
    : String(selectedValue);
  const options = [];
  if (includeBlank) {
    options.push(`<option value=""${selected === "" ? " selected" : ""}>None</option>`);
  }
  const values = new Set(levels.map(String));
  if (selected !== "" && !values.has(selected)) {
    values.add(selected);
  }
  for (const value of Array.from(values).sort((a, b) => Number(a) - Number(b))) {
    options.push(`<option value="${value}"${value === selected ? " selected" : ""}>${value}</option>`);
  }
  return options.join("");
}

function renderInspector() {
  const inspector = document.getElementById("inspector");
  if (!state.selected) {
    inspector.innerHTML = `<h2>Selection</h2><p class="muted">Select a region or mapnote to edit it.</p>`;
    return;
  }

  if (state.selected.kind === "region") {
    const mapDef = currentMaps()[state.selected.index];
    if (!mapDef) {
      state.selected = null;
      renderInspector();
      return;
    }
    const isWorld = mapDef.name === state.zoneData.world_map;
    inspector.innerHTML = `
      <h2>Region</h2>
      <div class="item-name">${escapeHtml(mapDef.name)}</div>
      <label class="field">
        <span>Layer</span>
        <input id="regionLevelInput" type="number" step="1" value="${Number(mapDef.level || 0)}" />
      </label>
      <label class="field">
        <span>Draw order</span>
        <input id="regionDrawInput" type="number" step="1" value="${Number(mapDef.draw_priority || 0)}" />
      </label>
      <div class="inspector-actions">
        <button type="button" class="secondary-btn" id="setWorldBtn">${isWorld ? "World map" : "Set as world map"}</button>
        <button type="button" class="danger-btn" id="removeRegionBtn">Remove region</button>
      </div>
    `;
    document.getElementById("regionLevelInput").addEventListener("change", (event) => {
      pushUndo();
      mapDef.level = Number.parseInt(event.currentTarget.value, 10) || 0;
      state.activeLevel = mapDef.level;
      markDirty();
      renderWorldMapSelect();
      renderList();
      renderMap();
    });
    document.getElementById("regionDrawInput").addEventListener("change", (event) => {
      pushUndo();
      mapDef.draw_priority = Number.parseInt(event.currentTarget.value, 10) || 0;
      markDirty();
      renderList();
      renderMap();
    });
    document.getElementById("setWorldBtn").addEventListener("click", () => {
      pushUndo();
      state.zoneData.world_map = mapDef.name;
      markDirty();
      renderWorldMapSelect();
      renderList();
      renderMap();
      renderInspector();
    });
    document.getElementById("removeRegionBtn").addEventListener("click", () => {
      if (!window.confirm(`Remove region "${mapDef.name}" from zone.json?`)) {
        return;
      }
      removeSelectedItem();
    });
    return;
  }

  const note = state.mapnotes[state.selected.index];
  if (!note) {
    state.selected = null;
    renderInspector();
    return;
  }
  const canLink = note.type === "maplink" || note.type === "elevator";
  inspector.innerHTML = `
    <h2>Mapnote</h2>
    <div class="item-name">${escapeHtml(note.display_name || note.name || "Mapnote")}</div>
    <div class="item-meta">${escapeHtml(note.type || "maplink")}${note.faction ? ` · ${escapeHtml(note.faction)}` : ""}${note.venture === true ? " · venture" : ""}</div>
    <label class="field">
      <span>Layer</span>
      <input id="noteLevelInput" type="number" step="1" value="${Number(note.level || 0)}" />
    </label>
    ${
      canLink
        ? `<label class="field">
            <span>Link to layer</span>
            <select id="noteTargetSelect">${levelOptions(note.target_level, true)}</select>
          </label>`
        : ""
    }
    <div class="inspector-actions">
      <button type="button" class="danger-btn" id="removeNoteBtn">Remove mapnote</button>
    </div>
  `;
  document.getElementById("noteLevelInput").addEventListener("change", (event) => {
    pushUndo();
    note.level = Number.parseInt(event.currentTarget.value, 10) || 0;
    markDirty();
    renderList();
    renderMap();
  });
  const targetSelect = document.getElementById("noteTargetSelect");
  if (targetSelect) {
    targetSelect.addEventListener("change", (event) => {
      pushUndo();
      const value = event.currentTarget.value;
      if (value === "") {
        delete note.target_level;
      } else {
        note.target_level = Number.parseInt(value, 10);
      }
      markDirty();
      renderList();
    });
  }
  document.getElementById("removeNoteBtn").addEventListener("click", () => {
    if (!window.confirm(`Remove mapnote "${note.name || "Mapnote"}"?`)) {
      return;
    }
    removeSelectedItem();
  });
}

function selectItem(kind, index) {
  state.selected = { kind, index };
  if (kind === "region") {
    const mapDef = currentMaps()[index];
    if (mapDef && mapDef.name !== state.zoneData.world_map) {
      state.activeLevel = Number(mapDef.level || 0);
    }
    if (mapDef) {
      map.fitBounds(toLeafletBounds(mapDef.bounds), { padding: [40, 40], maxZoom: 4 });
    }
  } else {
    const note = state.mapnotes[index];
    if (note) {
      state.activeLevel = Number(note.level || 0);
      map.panTo(mapnotePositionToLatLng(note.position));
    }
  }
  renderList();
  renderInspector();
  renderMap();
}

function renderWorldMapSelect() {
  const select = document.getElementById("worldMapSelect");
  const current = state.zoneData?.world_map || "";
  const options = [`<option value=""${current ? "" : " selected"}>None</option>`];
  for (const mapDef of currentMaps()) {
    const selected = mapDef.name === current ? " selected" : "";
    options.push(`<option value="${escapeHtml(mapDef.name)}"${selected}>${escapeHtml(mapDef.name)}</option>`);
  }
  select.innerHTML = options.join("");
}

function renderZoneSettings() {
  renderWorldMapSelect();
  document.getElementById("zoomThresholdInput").value = String(
    Number(state.zoneData?.region_zoom_threshold ?? 0)
  );
  const defaultZoom = Number(state.zoneData?.default_zoom);
  document.getElementById("defaultZoomInput").value = Number.isFinite(defaultZoom)
    ? String(defaultZoom)
    : "";
  document.getElementById("viewerLink").href = `./?zone=${encodeURIComponent(state.zoneSlug)}`;
}

function serializeZone() {
  return `${JSON.stringify(state.zoneData, null, 2)}\n`;
}

function serializeMapnotes() {
  const text = JSON.stringify(state.mapnotes, null, 2);
  return `${text.replace(/\[\n((?:\s*-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?,?\n)+)\s*\]/g, (match, body) => {
    const values = body
      .split("\n")
      .map((line) => line.trim().replace(/,$/, ""))
      .filter(Boolean);
    return `[${values.join(", ")}]`;
  })}\n`;
}

async function saveChanges() {
  applyZoneSettingsFromInputs();
  refreshDirtyState();
  setStatus("Saving…");
  document.getElementById("saveBtn").disabled = true;
  try {
    const zoneResponse = await fetch(`/api/zones/${encodeURIComponent(state.zoneSlug)}/zone`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.zoneData)
    });
    const notesResponse = await fetch(`/api/zones/${encodeURIComponent(state.zoneSlug)}/mapnotes`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.mapnotes)
    });
    const zoneResult = await zoneResponse.json();
    const notesResult = await notesResponse.json();
    if (!zoneResponse.ok) {
      throw new Error(zoneResult.error || "Failed to save zone.json");
    }
    if (!notesResponse.ok) {
      throw new Error(notesResult.error || "Failed to save mapnotes.json");
    }
    state.originalZoneText = serializeZone();
    state.originalMapnotesText = serializeMapnotes();
    state.savedSnapshot = currentSnapshot();
    state.dirty = false;
    document.getElementById("saveBtn").disabled = true;
    setStatus("Saved");
  } catch (error) {
    document.getElementById("saveBtn").disabled = false;
    setStatus(error.message);
  }
}

async function loadZones() {
  const response = await fetch("/api/zones");
  if (!response.ok) {
    throw new Error("Could not list zones. Start the editor with python server.py.");
  }
  const data = await response.json();
  state.zones = Array.isArray(data.zones) ? data.zones : [];
  const select = document.getElementById("zoneSelect");
  select.innerHTML = state.zones
    .map((zone) => {
      const selected = zone.slug === state.zoneSlug ? " selected" : "";
      return `<option value="${escapeHtml(zone.slug)}"${selected}>${escapeHtml(zone.name)}</option>`;
    })
    .join("");
  if (!state.zones.some((zone) => zone.slug === state.zoneSlug) && state.zones[0]) {
    state.zoneSlug = state.zones[0].slug;
    select.value = state.zoneSlug;
  }
}

async function loadZone(slug) {
  if (state.dirty && !window.confirm("Discard unsaved changes?")) {
    document.getElementById("zoneSelect").value = state.zoneSlug;
    return;
  }

  setStatus(`Loading ${slug}…`);
  const zoneResponse = await fetch(`assets/${slug}/zone.json`, { cache: "no-store" });
  if (!zoneResponse.ok) {
    throw new Error(`Could not load zone.json for ${slug}`);
  }
  const notesResponse = await fetch(`assets/${slug}/mapnotes.json`, { cache: "no-store" });
  state.zoneSlug = slug;
  state.zoneData = await zoneResponse.json();
  state.mapnotes = notesResponse.ok ? await notesResponse.json() : [];
  if (!Array.isArray(state.zoneData.maps)) {
    state.zoneData.maps = [];
  }
  if (!Array.isArray(state.mapnotes)) {
    state.mapnotes = [];
  }
  state.selected = null;
  state.activeLevel = 0;
  state.dirty = false;
  state.undoStack = [];
  state.savedSnapshot = currentSnapshot();
  map._loadedOnce = false;
  document.getElementById("saveBtn").disabled = true;
  const url = new URL(window.location.href);
  url.searchParams.set("zone", slug);
  window.history.replaceState({}, "", url);

  renderZoneSettings();
  renderList();
  renderInspector();
  renderMap();
  setStatus(`${currentMaps().length} regions, ${state.mapnotes.length} mapnotes`);
}

function bindUi() {
  document.getElementById("zoneSelect").addEventListener("change", (event) => {
    loadZone(event.currentTarget.value).catch((error) => setStatus(error.message));
  });
  document.getElementById("worldMapSelect").addEventListener("change", (event) => {
    pushUndo();
    state.zoneData.world_map = event.currentTarget.value || null;
    markDirty();
    renderList();
    renderMap();
    renderInspector();
  });
  document.getElementById("zoomThresholdInput").addEventListener("input", () => {
    refreshDirtyState();
  });
  document.getElementById("zoomThresholdInput").addEventListener("change", (event) => {
    pushUndo();
    state.zoneData.region_zoom_threshold = Number(event.currentTarget.value);
    markDirty();
    updateEditorVisibility();
  });
  document.getElementById("worldMapDisplaySelect").addEventListener("change", (event) => {
    state.worldMapDisplay = event.currentTarget.value === "viewer" ? "viewer" : "always";
    updateEditorVisibility();
  });
  document.getElementById("defaultZoomInput").addEventListener("input", () => {
    refreshDirtyState();
  });
  document.getElementById("defaultZoomInput").addEventListener("change", (event) => {
    pushUndo();
    const value = event.currentTarget.value.trim();
    if (value === "") {
      delete state.zoneData.default_zoom;
    } else {
      state.zoneData.default_zoom = Number(value);
    }
    markDirty();
  });
  document.getElementById("useCurrentZoomBtn").addEventListener("click", () => {
    pushUndo();
    state.zoneData.default_zoom = Number(map.getZoom().toFixed(2));
    document.getElementById("defaultZoomInput").value = String(state.zoneData.default_zoom);
    markDirty();
  });
  document.getElementById("filterInput").addEventListener("input", (event) => {
    state.filter = event.currentTarget.value;
    renderList();
  });
  document.querySelectorAll(".tab-btn").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((tab) => {
        tab.classList.toggle("is-active", tab === button);
      });
      renderList();
    });
  });
  document.getElementById("saveBtn").addEventListener("click", () => {
    saveChanges();
  });
  map.on("zoomend", () => {
    updateEditorVisibility();
  });
  map.on("click", (event) => {
    const hits = state.overlays
      .filter((overlay) => !overlay.isWorld && map.hasLayer(overlay.layer) && overlay.bounds.contains(event.latlng))
      .sort((a, b) => Number(b.mapDef.draw_priority || 0) - Number(a.mapDef.draw_priority || 0));
    if (hits[0]) {
      const index = currentMaps().indexOf(hits[0].mapDef);
      if (index >= 0) {
        selectItem("region", index);
      }
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty) {
      return;
    }
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
      event.preventDefault();
      undoLastChange();
      return;
    }
    if (event.key === "Delete" && !isTypingTarget(event.target)) {
      event.preventDefault();
      removeSelectedItem();
    }
  });
}

async function init() {
  bindUi();
  try {
    await loadZones();
    await loadZone(state.zoneSlug);
    map.invalidateSize();
  } catch (error) {
    setStatus(error.message);
  }
}

init();
