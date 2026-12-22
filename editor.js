const map = L.map("map", {
  crs: L.CRS.Simple,
  zoomControl: false,
  minZoom: -1
});
map.attributionControl.setPrefix(
  '<a href="https://leafletjs.com" title="A JavaScript library for interactive maps">Leaflet</a>'
);
map.attributionControl.addAttribution(
  '<span class="attribution-broadsword" title="Maps have been taken directly from the game">Broadsword</span>'
);
L.control.zoom({ position: "bottomright" }).addTo(map);
enableFixedWheelZoom(map);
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
  listFilter: "all",
  selected: null,
  selectedMaps: new Set(),
  activeView: "outdoor",
  overlays: [],
  mapnoteMarkers: [],
  highlight: null,
  dirty: false,
  undoStack: [],
  savedSnapshot: ""
};

function enableFixedWheelZoom(mapInstance) {
  mapInstance.scrollWheelZoom.disable();

  let wheelTimer = null;
  let wheelDelta = 0;
  let wheelEvent = null;

  L.DomEvent.on(mapInstance.getContainer(), "wheel", (event) => {
    const delta = L.DomEvent.getWheelDelta(event);
    L.DomEvent.preventDefault(event);
    L.DomEvent.stopPropagation(event);
    if (!delta) {
      return;
    }

    wheelDelta = delta;
    wheelEvent = event;
    if (wheelTimer !== null) {
      return;
    }

    wheelTimer = window.setTimeout(() => {
      wheelTimer = null;
      const zoom = mapInstance.getZoom();
      const nextZoom = Math.max(
        mapInstance.getMinZoom(),
        Math.min(mapInstance.getMaxZoom(), zoom + (wheelDelta > 0 ? 1 : -1))
      );
      wheelDelta = 0;
      if (nextZoom === zoom || !wheelEvent) {
        return;
      }
      mapInstance.setZoomAround(mapInstance.mouseEventToContainerPoint(wheelEvent), nextZoom);
    }, mapInstance.options.wheelDebounceTime || 40);
  });
}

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

function interiorIdFor(mapName) {
  return String(mapName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "interior";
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
  const linkThreshold = Number(document.getElementById("linkZoomThresholdInput").value);
  if (
    Number.isFinite(linkThreshold) &&
    Number(state.zoneData.link_zoom_threshold ?? state.zoneData.region_zoom_threshold ?? 0) !== linkThreshold
  ) {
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
  const linkThreshold = Number(document.getElementById("linkZoomThresholdInput").value);
  if (Number.isFinite(linkThreshold)) {
    state.zoneData.link_zoom_threshold = linkThreshold;
  }
  const defaultZoom = readDefaultZoomInput();
  if (defaultZoom.empty) {
    delete state.zoneData.default_zoom;
  } else if (defaultZoom.value !== null) {
    state.zoneData.default_zoom = defaultZoom.value;
  }
  syncWorldMapRoles();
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
    selectedMaps: Array.from(state.selectedMaps),
    activeView: state.activeView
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
  state.selectedMaps = new Set(previous.selectedMaps || []);
  state.activeView = previous.activeView || "outdoor";
  restoreEditorView();
}

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function currentMaps() {
  return Array.isArray(state.zoneData?.maps) ? state.zoneData.maps : [];
}

function mapView(mapDef) {
  if (mapDef?.role === "interior" && mapDef.interior) {
    return String(mapDef.interior);
  }
  return "outdoor";
}

function availableViews() {
  const views = ["outdoor"];
  const seen = new Set(views);
  for (const mapDef of currentMaps()) {
    if (mapDef.role === "interior" && mapDef.interior && !seen.has(mapDef.interior)) {
      seen.add(mapDef.interior);
      views.push(mapDef.interior);
    }
  }
  return views;
}

function syncWorldMapRoles() {
  const worldMap = state.zoneData?.world_map || null;
  for (const mapDef of currentMaps()) {
    if (worldMap && mapDef.name === worldMap) {
      mapDef.role = "world";
      mapDef.interior = null;
    } else if (mapDef.role === "world") {
      mapDef.role = "outdoor";
      mapDef.interior = null;
    }
  }
}

function isUnpairedLink(note) {
  return (note.type === "maplink" || note.type === "elevator") && !note.target_view;
}

function isMissingInterior(mapDef) {
  return mapDef.role === "interior" && !mapDef.interior;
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
    state.selectedMaps.delete(state.selected.index);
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

function setLayerVisible(layer, shouldShow) {
  if (shouldShow) {
    if (!map.hasLayer(layer)) {
      layer.addTo(map);
    }
  } else if (map.hasLayer(layer)) {
    map.removeLayer(layer);
  }
}

function outdoorMaps() {
  return currentMaps().filter((mapDef) => mapDef.role === "outdoor" && mapDef.hidden !== true);
}

function updateEditorVisibility() {
  const outdoorMapsPresent = outdoorMaps().length > 0;
  for (const overlay of state.overlays) {
    const role = overlay.mapDef.role || "outdoor";
    let shouldShow = false;
    if (state.activeView === "outdoor") {
      shouldShow = role === "outdoor" || (role === "world" && !outdoorMapsPresent);
    } else {
      shouldShow = role === "interior" && overlay.mapDef.interior === state.activeView;
    }
    setLayerVisible(overlay.layer, shouldShow && overlay.mapDef.hidden !== true);
  }

  for (const entry of state.mapnoteMarkers) {
    const note = state.mapnotes[entry.index];
    const shouldShow = Boolean(note) && String(note.view || "outdoor") === state.activeView;
    setLayerVisible(entry.marker, shouldShow);
  }
}

function renderMap() {
  clearMapLayers();
  if (!state.zoneData) {
    return;
  }

  let combinedBounds = null;
  for (const mapDef of currentMaps()) {
    const bounds = toLeafletBounds(mapDef.bounds);
    const imageUrl = `assets/${state.zoneSlug}/${String(mapDef.image || "").replace(/^\/+/, "")}`;
    const overlay = L.imageOverlay(imageUrl, bounds, {
      opacity: 1,
      interactive: false
    });
    overlay.setZIndex(mapDef.role === "world" ? 200 : 1000 + Number(mapDef.draw_priority || 0));
    state.overlays.push({ mapDef, layer: overlay, bounds });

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
    const outdoorPresent = outdoorMaps().length > 0;
    let previewBounds = null;
    for (const overlay of state.overlays) {
      const role = overlay.mapDef.role || "outdoor";
      const include = outdoorPresent ? role === "outdoor" : role === "world" || role === "outdoor";
      if (!include || overlay.mapDef.hidden === true) {
        continue;
      }
      if (!previewBounds) {
        previewBounds = L.latLngBounds(overlay.bounds.getSouthWest(), overlay.bounds.getNorthEast());
      } else {
        previewBounds.extend(overlay.bounds);
      }
    }
    map.fitBounds(previewBounds || combinedBounds, { padding: [20, 20] });
    map.setMaxBounds(combinedBounds.pad(0.5));
    const defaultZoom = Number(state.zoneData.default_zoom);
    if (Number.isFinite(defaultZoom)) {
      map.setZoom(defaultZoom);
    }
    map._loadedOnce = true;
  }

  updateEditorVisibility();
  updateHighlight();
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

function matchesFilter(text) {
  const filter = state.filter.trim().toLowerCase();
  return !filter || String(text).toLowerCase().includes(filter);
}

function renderViewSelect() {
  const select = document.getElementById("viewSelect");
  const views = availableViews();
  if (!views.includes(state.activeView)) {
    state.activeView = "outdoor";
  }
  select.innerHTML = views
    .map((view) => {
      const selected = view === state.activeView ? " selected" : "";
      const label = view === "outdoor" ? "Outdoor" : view;
      return `<option value="${escapeHtml(view)}"${selected}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

function renderList() {
  const list = document.getElementById("itemList");
  if (state.activeTab === "regions") {
    const rows = currentMaps()
      .map((mapDef, index) => ({ mapDef, index }))
      .filter(({ mapDef }) => matchesFilter(mapDef.name))
      .filter(({ mapDef }) => state.listFilter !== "missing-interior" || isMissingInterior(mapDef) || (mapDef.role === "interior" && !mapDef.interior))
      .map(({ mapDef, index }) => {
        const selected = state.selected?.kind === "region" && state.selected.index === index;
        const world = mapDef.name === state.zoneData.world_map ? " · world map" : "";
        const interior = mapDef.role === "interior" ? ` · ${mapDef.interior || "no interior"}` : "";
        const checked = state.selectedMaps.has(index) ? " checked" : "";
        const checkbox = mapDef.role === "interior"
          ? `<input type="checkbox" class="map-select" data-index="${index}"${checked} />`
          : `<span></span>`;
        return `
          <button type="button" class="item-row${selected ? " is-selected" : ""}" data-kind="region" data-index="${index}">
            <span class="item-row-main">
              ${checkbox}
              <span>
                <span class="item-name">${escapeHtml(mapDef.name)}</span>
                <span class="item-meta">${escapeHtml(mapDef.role || "outdoor")}${interior}${world}</span>
              </span>
            </span>
          </button>
        `;
      })
      .join("");
    list.innerHTML = rows || `<div class="item-row"><span class="item-meta">No regions</span></div>`;
  } else {
    const rows = state.mapnotes
      .map((note, index) => ({ note, index }))
      .filter(({ note }) => matchesFilter(`${note.display_name || ""} ${note.name || ""} ${note.type || ""} ${note.faction || ""} ${note.view || ""} ${note.target_view || ""}`))
      .filter(({ note }) => state.listFilter !== "unpaired" || isUnpairedLink(note))
      .map(({ note, index }) => {
        const selected = state.selected?.kind === "mapnote" && state.selected.index === index;
        const target = note.target_view ? ` · to ${note.target_view}` : "";
        const unpaired = isUnpairedLink(note) ? " · unpaired" : "";
        const faction = note.faction ? ` · ${note.faction}` : "";
        const venture = note.venture === true ? " · venture" : "";
        return `
          <button type="button" class="item-row${selected ? " is-selected" : ""}" data-kind="mapnote" data-index="${index}">
            <span class="item-name">${escapeHtml(note.display_name || note.name || "Mapnote")}</span>
            <span class="item-meta">${escapeHtml(note.type || "maplink")} · ${escapeHtml(note.view || "outdoor")}${escapeHtml(target)}${unpaired}${escapeHtml(faction)}${venture}</span>
          </button>
        `;
      })
      .join("");
    list.innerHTML = rows || `<div class="item-row"><span class="item-meta">No mapnotes</span></div>`;
  }

  list.querySelectorAll(".item-row[data-kind]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.classList.contains("map-select")) {
        return;
      }
      selectItem(row.dataset.kind, Number(row.dataset.index));
    });
  });
  list.querySelectorAll(".map-select").forEach((checkbox) => {
    checkbox.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    checkbox.addEventListener("change", (event) => {
      const index = Number(event.currentTarget.dataset.index);
      if (event.currentTarget.checked) {
        state.selectedMaps.add(index);
      } else {
        state.selectedMaps.delete(index);
      }
    });
  });
}

function viewOptions(selectedValue, includeBlank) {
  const selected = selectedValue === "" || selectedValue === null || selectedValue === undefined
    ? ""
    : String(selectedValue);
  const options = [];
  if (includeBlank) {
    options.push(`<option value=""${selected === "" ? " selected" : ""}>None</option>`);
  }
  const values = new Set(availableViews());
  if (selected !== "" && !values.has(selected)) {
    values.add(selected);
  }
  for (const value of values) {
    const label = value === "outdoor" ? "Outdoor" : value;
    options.push(`<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`);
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
        <span>Role</span>
        <select id="regionRoleSelect">
          <option value="world"${mapDef.role === "world" ? " selected" : ""}>World</option>
          <option value="outdoor"${mapDef.role === "outdoor" ? " selected" : ""}>Outdoor</option>
          <option value="interior"${mapDef.role === "interior" ? " selected" : ""}>Interior</option>
        </select>
      </label>
      <label class="field">
        <span>Interior</span>
        <input id="regionInteriorInput" type="text" value="${escapeHtml(mapDef.interior || "")}" ${mapDef.role === "interior" ? "" : "disabled"} />
      </label>
      <div class="inspector-actions">
        <button type="button" class="secondary-btn" id="setWorldBtn">${isWorld ? "World map" : "Set as world map"}</button>
        <button type="button" class="secondary-btn" id="splitInteriorBtn">Split to own interior</button>
        <button type="button" class="danger-btn" id="removeRegionBtn">Remove region</button>
      </div>
    `;
    document.getElementById("regionRoleSelect").addEventListener("change", (event) => {
      pushUndo();
      const role = event.currentTarget.value;
      mapDef.role = role;
      if (role === "world") {
        state.zoneData.world_map = mapDef.name;
        mapDef.interior = null;
        syncWorldMapRoles();
      } else if (role === "outdoor") {
        if (state.zoneData.world_map === mapDef.name) {
          state.zoneData.world_map = null;
        }
        mapDef.interior = null;
      } else {
        if (state.zoneData.world_map === mapDef.name) {
          state.zoneData.world_map = null;
        }
        mapDef.interior = mapDef.interior || interiorIdFor(mapDef.name);
      }
      state.activeView = mapView(mapDef);
      markDirty();
      renderWorldMapSelect();
      renderViewSelect();
      renderList();
      renderMap();
      renderInspector();
    });
    document.getElementById("regionInteriorInput").addEventListener("change", (event) => {
      pushUndo();
      const value = event.currentTarget.value.trim();
      mapDef.interior = value || interiorIdFor(mapDef.name);
      mapDef.role = "interior";
      state.activeView = mapDef.interior;
      markDirty();
      renderViewSelect();
      renderList();
      renderMap();
    });
    document.getElementById("setWorldBtn").addEventListener("click", () => {
      pushUndo();
      state.zoneData.world_map = mapDef.name;
      syncWorldMapRoles();
      markDirty();
      renderWorldMapSelect();
      renderViewSelect();
      renderList();
      renderMap();
      renderInspector();
    });
    document.getElementById("splitInteriorBtn").addEventListener("click", () => {
      if (mapDef.role !== "interior") {
        setStatus("Only interior maps can be split.");
        return;
      }
      pushUndo();
      const oldInterior = mapDef.interior;
      const nextInterior = interiorIdFor(mapDef.name);
      mapDef.interior = nextInterior;
      const bounds = toLeafletBounds(mapDef.bounds);
      for (const note of state.mapnotes) {
        if (String(note.view || "") !== String(oldInterior || "")) {
          continue;
        }
        if (!Array.isArray(note.position) || note.position.length < 2) {
          continue;
        }
        if (bounds.contains(mapnotePositionToLatLng(note.position))) {
          note.view = nextInterior;
        }
      }
      state.activeView = nextInterior;
      markDirty();
      restoreEditorView();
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
      <span>View</span>
      <select id="noteViewSelect">${viewOptions(note.view || "outdoor", false)}</select>
    </label>
    ${
      canLink
        ? `<label class="field">
            <span>Target view</span>
            <select id="noteTargetSelect">${viewOptions(note.target_view, true)}</select>
          </label>`
        : ""
    }
    <div class="inspector-actions">
      <button type="button" class="danger-btn" id="removeNoteBtn">Remove mapnote</button>
    </div>
  `;
  document.getElementById("noteViewSelect").addEventListener("change", (event) => {
    pushUndo();
    note.view = event.currentTarget.value || "outdoor";
    state.activeView = note.view;
    markDirty();
    renderViewSelect();
    renderList();
    renderMap();
  });
  const targetSelect = document.getElementById("noteTargetSelect");
  if (targetSelect) {
    targetSelect.addEventListener("change", (event) => {
      pushUndo();
      const value = event.currentTarget.value;
      if (value === "") {
        delete note.target_view;
        delete note.target_position;
      } else {
        note.target_view = value;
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
    if (mapDef) {
      state.activeView = mapView(mapDef);
      map.fitBounds(toLeafletBounds(mapDef.bounds), { padding: [40, 40], maxZoom: 4 });
    }
  } else {
    const note = state.mapnotes[index];
    if (note) {
      state.activeView = String(note.view || "outdoor");
      map.panTo(mapnotePositionToLatLng(note.position));
    }
  }
  renderViewSelect();
  renderList();
  renderInspector();
  renderMap();
}

function mergeSelectedInteriors() {
  const indexes = Array.from(state.selectedMaps).filter((index) => currentMaps()[index]?.role === "interior");
  if (indexes.length < 2) {
    setStatus("Select at least two interior maps to merge.");
    return;
  }
  const maps = indexes.map((index) => currentMaps()[index]);
  const oldIds = new Set(maps.map((mapDef) => mapDef.interior).filter(Boolean));
  const nextInterior = maps[0].interior || interiorIdFor(maps[0].name);
  const deleteConnecting = window.confirm(
    "Merge these interiors? Connecting notes between them can be deleted next."
  );
  if (!deleteConnecting && !window.confirm("Merge without deleting connecting notes?")) {
    return;
  }
  const removeNotes = deleteConnecting
    ? window.confirm("Delete notes that only connect the merged interiors?")
    : false;
  pushUndo();
  for (const mapDef of maps) {
    mapDef.role = "interior";
    mapDef.interior = nextInterior;
  }
  for (const note of state.mapnotes) {
    if (oldIds.has(note.view)) {
      note.view = nextInterior;
    }
    if (oldIds.has(note.target_view)) {
      note.target_view = nextInterior;
    }
  }
  if (removeNotes) {
    state.mapnotes = state.mapnotes.filter(
      (note) => !(note.view === nextInterior && note.target_view === nextInterior)
    );
  }
  state.selectedMaps = new Set();
  state.selected = null;
  state.activeView = nextInterior;
  restoreEditorView();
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
  renderViewSelect();
  document.getElementById("zoomThresholdInput").value = String(
    Number(state.zoneData?.region_zoom_threshold ?? 0)
  );
  document.getElementById("linkZoomThresholdInput").value = String(
    Number(state.zoneData?.link_zoom_threshold ?? state.zoneData?.region_zoom_threshold ?? 0)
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
  if (state.zoneData.link_zoom_threshold === undefined) {
    state.zoneData.link_zoom_threshold = Number(state.zoneData.region_zoom_threshold ?? 0);
  }
  syncWorldMapRoles();
  state.selected = null;
  state.selectedMaps = new Set();
  state.activeView = "outdoor";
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
    syncWorldMapRoles();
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
  });
  document.getElementById("linkZoomThresholdInput").addEventListener("input", () => {
    refreshDirtyState();
  });
  document.getElementById("linkZoomThresholdInput").addEventListener("change", (event) => {
    pushUndo();
    state.zoneData.link_zoom_threshold = Number(event.currentTarget.value);
    markDirty();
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
  document.getElementById("viewSelect").addEventListener("change", (event) => {
    state.activeView = event.currentTarget.value || "outdoor";
    renderMap();
  });
  document.getElementById("filterInput").addEventListener("input", (event) => {
    state.filter = event.currentTarget.value;
    renderList();
  });
  document.getElementById("listFilterSelect").addEventListener("change", (event) => {
    state.listFilter = event.currentTarget.value;
    renderList();
  });
  document.getElementById("mergeInteriorsBtn").addEventListener("click", () => {
    mergeSelectedInteriors();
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
  map.on("click", (event) => {
    const hits = state.overlays
      .filter((overlay) => map.hasLayer(overlay.layer) && overlay.bounds.contains(event.latlng))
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
