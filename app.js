const map = L.map("map", {
  crs: L.CRS.Simple,
  zoomControl: false,
  doubleClickZoom: false,
  minZoom: -1
});
map.attributionControl.setPrefix(
  '<a href="https://leafletjs.com" title="A JavaScript library for interactive maps">Leaflet</a>'
);
map.attributionControl.addAttribution(
  '<span class="attribution-broadsword" title="Maps have been taken directly from the game">Broadsword</span> <span aria-hidden="true">|</span> made by Sinrai'
);
map.createPane("glowPane");
map.getPane("glowPane").style.zIndex = 620;
map.createPane("contentPane");
map.getPane("contentPane").style.zIndex = 650;
map.createPane("poiOverlayPane");
map.getPane("poiOverlayPane").style.zIndex = 660;
map.getPane("tooltipPane").style.zIndex = 700;

const zoomControl = L.control.zoom({ position: "bottomright" });
zoomControl.addTo(map);
enableFixedWheelZoom(map);

const urlParams = new URLSearchParams(window.location.search);
const requestedZoom = Number.parseFloat(urlParams.get("zoom") ?? "");
const MAPNOTE_ICON_MAX = 32;
const MAPNOTE_ANGLE_OFFSET_DEG = 0;
const STANDARD_LAYERS = [
  { id: "elite", name: "Elite Targets", color: "#f1c40f" },
  { id: "beastmaster", name: "Beastmaster", color: "#2ecc71" },
  { id: "loremaster", name: "Loremaster", color: "#9b59b6" },
  { id: "venture", name: "Venture Targets", color: "#e67e22" }
];
const MODE_VALUES = new Set(["normal", "classic", "expert"]);
const SINGLE_FACTION_ZONES = {
  tython: "republic",
  ord_mantell: "republic",
  coruscant: "republic",
  balmorrarep: "republic",
  tarisrep: "republic",
  korriban: "imperial",
  hutta: "imperial",
  dromund_kaas: "imperial",
  balmorraimp: "imperial",
  tarisimp: "imperial"
};
const GALAXY_SLUG = "galaxy";
const GALAXY_ASSET_BASE = "assets/galaxy";
const GALAXY_FIT_PADDING = 16;
// Zoom levels available above the default zoom, which is also the minimum.
const GALAXY_ZOOM_LEVELS = 2;
// Planet image size in pixels at zoom 0, and how fast it grows compared with the map.
const PLANET_BASE_SIZE = 40;
const PLANET_ZOOM_GROWTH = 0.6;

const state = {
  zoneSlug: urlParams.get("zone") || GALAXY_SLUG,
  zoneAssetBase: "",
  showZoomDebug: urlParams.get("debug") === "1",
  requestedZoom: Number.isFinite(requestedZoom) ? requestedZoom : null,
  defaultZoom: null,
  regionZoomThreshold: 0,
  linkZoomThreshold: 0,
  worldMapName: "",
  worldMapUnderlay: false,
  activeView: "outdoor",
  worldLayers: [],
  outdoorLayers: [],
  interiorLayers: [],
  contentLayers: [],
  mapnoteGroup: L.layerGroup(),
  mapnoteMarkers: [],
  contentGroup: L.layerGroup(),
  interiorAnchorById: {},
  filters: readFilterDefaults()
};

function parseBooleanParam(name, defaultValue) {
  if (!urlParams.has(name)) {
    return defaultValue;
  }
  const raw = String(urlParams.get(name) ?? "").trim().toLowerCase();
  if (raw === "" || raw === "1" || raw === "true" || raw === "on" || raw === "yes") {
    return true;
  }
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") {
    return false;
  }
  return defaultValue;
}

function parseModeParam(defaultValue) {
  const raw = String(urlParams.get("mode") ?? "").trim().toLowerCase().replaceAll("-", "_");
  if (raw === "classic_venture") {
    return "classic";
  }
  if (raw === "expert_venture") {
    return "expert";
  }
  return MODE_VALUES.has(raw) ? raw : defaultValue;
}

function readFilterDefaults() {
  const layers = {};
  for (const layer of STANDARD_LAYERS) {
    layers[layer.id] = parseBooleanParam(layer.id, false);
  }
  return {
    imperial: parseBooleanParam("imperial", true),
    republic: parseBooleanParam("republic", true),
    mode: parseModeParam("normal"),
    layers
  };
}

function toLeafletBounds(bounds) {
  const [[minX, minY], [maxX, maxY]] = bounds;
  return L.latLngBounds(L.latLng(minY, minX), L.latLng(maxY, maxX));
}

function hasWorldMap() {
  return Boolean(state.worldMapName) && state.worldLayers.length > 0;
}

function isInteriorView() {
  return state.activeView !== "outdoor";
}

function isWorldView() {
  if (isInteriorView() || !hasWorldMap()) {
    return false;
  }
  return map.getZoom() <= state.regionZoomThreshold;
}

function isOutdoorView() {
  return !isInteriorView() && !isWorldView();
}

function linksVisible() {
  return map.getZoom() > state.linkZoomThreshold;
}

function outdoorMinZoom() {
  if (Number.isFinite(state.defaultZoom)) {
    return state.defaultZoom;
  }
  return -1;
}

function mapLinkShowZoom() {
  return Math.floor(Number(state.linkZoomThreshold) || 0) + 1;
}

function minZoomForView(viewId) {
  return viewId !== "outdoor" ? mapLinkShowZoom() : outdoorMinZoom();
}

function applyMinZoomForView() {
  const minZoom = minZoomForView(state.activeView);
  map.setMinZoom(minZoom);
  if (map.getZoom() < minZoom) {
    map.setZoom(minZoom, { animate: false });
  }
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

function normalizeFaction(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "imperial" || raw === "imp") {
    return "imperial";
  }
  if (raw === "republic" || raw === "rep") {
    return "republic";
  }
  if (raw === "shared" || raw === "both") {
    return "shared";
  }
  return "";
}

function markerFactions(markerDef) {
  if (Array.isArray(markerDef.factions)) {
    const values = markerDef.factions.map(normalizeFaction).filter(Boolean);
    if (values.includes("imperial") && values.includes("republic")) {
      return "shared";
    }
    if (values.includes("imperial")) {
      return "imperial";
    }
    if (values.includes("republic")) {
      return "republic";
    }
  }
  return normalizeFaction(markerDef.faction);
}

function markerModes(markerDef) {
  const values = [];
  if (Array.isArray(markerDef.modes)) {
    values.push(...markerDef.modes);
  }
  if (markerDef.mode) {
    values.push(markerDef.mode);
  }
  const modes = values
    .map((value) => String(value || "").trim().toLowerCase().replaceAll("-", "_"))
    .map((value) => (value === "classic_venture" ? "classic" : value === "expert_venture" ? "expert" : value))
    .filter((value) => MODE_VALUES.has(value));
  return modes.length > 0 ? modes : ["normal"];
}

function zoneFaction() {
  return SINGLE_FACTION_ZONES[state.zoneSlug] || "";
}

function zoneShowsFactionFilter() {
  return !zoneFaction() && state.zoneSlug !== "crash_site_outpost";
}

function zoneShowsModeFilter() {
  return state.zoneSlug !== "crash_site_outpost";
}

function applyZoneFactionFilters() {
  if (!zoneShowsFactionFilter()) {
    state.filters.imperial = true;
    state.filters.republic = true;
  }
}

function factionVisible(faction) {
  if (faction === "imperial") {
    return state.filters.imperial;
  }
  if (faction === "republic") {
    return state.filters.republic;
  }
  if (faction === "shared") {
    return state.filters.imperial || state.filters.republic;
  }
  return state.filters.imperial || state.filters.republic;
}

function layerEnabled(layerId) {
  return state.filters.layers[layerId] === true;
}

function markerVisible(layerDef, markerDef) {
  if (!layerEnabled(layerDef.id)) {
    return false;
  }
  if (!markerModes(markerDef).includes(state.filters.mode)) {
    return false;
  }
  return factionVisible(markerFactions(markerDef));
}

function mapnoteVisibleByFilter(mapnoteEntry) {
  if (mapnoteEntry.type !== "quicktravel") {
    return true;
  }
  const isVenture = mapnoteEntry.venture === true;
  if (state.filters.mode === "normal" && isVenture) {
    return false;
  }
  return factionVisible(mapnoteEntry.faction);
}

function updateLayerVisibility() {
  const worldView = isWorldView();
  const outdoorView = isOutdoorView();
  const interiorView = isInteriorView();
  const showOutdoorSurface = outdoorView && state.outdoorLayers.length === 0;
  const showWorldUnderlay = outdoorView && state.worldMapUnderlay;

  for (const layerDef of state.worldLayers) {
    setLayerVisible(layerDef.layer, worldView || showOutdoorSurface || showWorldUnderlay);
  }

  for (const layerDef of state.outdoorLayers) {
    setLayerVisible(layerDef.layer, outdoorView);
  }

  for (const layerDef of state.interiorLayers) {
    setLayerVisible(layerDef.layer, interiorView && layerDef.interior === state.activeView);
  }

  renderContentMarkers();

  let visibleMapnoteCount = 0;
  for (const mapnoteEntry of state.mapnoteMarkers) {
    let shouldShowMapnote = false;
    if (mapnoteEntry.type === "quicktravel") {
      shouldShowMapnote = interiorView
        ? mapnoteEntry.view === state.activeView
        : true;
    } else if (!worldView && mapnoteEntry.view === state.activeView) {
      if (mapnoteEntry.type === "maplink" || mapnoteEntry.type === "elevator") {
        shouldShowMapnote = linksVisible();
      } else {
        shouldShowMapnote = true;
      }
    }
    if (shouldShowMapnote && !mapnoteVisibleByFilter(mapnoteEntry)) {
      shouldShowMapnote = false;
    }
    if (shouldShowMapnote) {
      if (!state.mapnoteGroup.hasLayer(mapnoteEntry.marker)) {
        state.mapnoteGroup.addLayer(mapnoteEntry.marker);
      }
      visibleMapnoteCount += 1;
    } else if (state.mapnoteGroup.hasLayer(mapnoteEntry.marker)) {
      state.mapnoteGroup.removeLayer(mapnoteEntry.marker);
    }
  }

  if (visibleMapnoteCount > 0 && state.mapnoteMarkers.length > 0) {
    state.mapnoteGroup.addTo(map);
    state.mapnoteGroup.eachLayer((marker) => {
      if (typeof marker.bringToFront === "function") {
        marker.bringToFront();
      }
    });
  } else {
    map.removeLayer(state.mapnoteGroup);
  }
}

function createCoordsControl() {
  const CoordsControl = L.Control.extend({
    options: { position: "topleft" },
    onAdd() {
      const container = L.DomUtil.create("div", "swtor-control coords-control");
      container.innerHTML = `<div class="coords-value" id="coordsValue">x:     - | y:     -</div>`;
      L.DomEvent.disableClickPropagation(container);
      return container;
    }
  });
  map.addControl(new CoordsControl());
}

function createZoomDebugControl() {
  if (!state.showZoomDebug) {
    return;
  }
  if (document.getElementById("zoomDebugValue")) {
    return;
  }

  const container = document.createElement("div");
  container.className = "swtor-control zoom-debug-box";
  container.innerHTML = `<div class="coords-value" id="zoomDebugValue">zoom: -</div>`;
  document.body.appendChild(container);
}

function formatCoord(value) {
  const rounded = String(Math.round(value * 10));
  const maxFive = rounded.length > 5 ? rounded.slice(0, 5) : rounded;
  return maxFive.padStart(5, " ");
}

function updateZoomDebugValue() {
  if (!state.showZoomDebug) {
    return;
  }

  const zoomDebugValue = document.getElementById("zoomDebugValue");
  if (zoomDebugValue) {
    zoomDebugValue.textContent = `zoom: ${map.getZoom().toFixed(2)}`;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function resolveAssetUrl(zoneAssetBase, assetPath) {
  const path = String(assetPath || "");
  if (!path) {
    return "";
  }
  if (/^(https?:)?\/\//.test(path)) {
    return path;
  }
  return `${zoneAssetBase}/${path.replace(/^\/+/, "")}`;
}

function markerCoordsToLatLng(coord) {
  const [x10, y10] = coord;
  return L.latLng(-Number(y10) / 10, Number(x10) / 10);
}

/** Mapnotes use `position: [x, z]` in in-game coordinates (10× map units). */
function mapnotePositionToLatLng(position) {
  const x = Number(position[0]);
  const z = Number(position[1]);
  return L.latLng(-z / 10, x / 10);
}

function createMapnoteIcon(type, angleDeg) {
  const src = `assets/map_general/${type}.png`;
  const angle = Number(angleDeg) + MAPNOTE_ANGLE_OFFSET_DEG;
  const box = MAPNOTE_ICON_MAX;
  return L.divIcon({
    className: "mapnote-icon",
    html: `<div class="mapnote-icon-inner" style="width:${box}px;height:${box}px;"><img src="${escapeHtml(src)}" alt="" class="mapnote-icon-img" style="transform: rotate(${angle}deg);" /></div>`,
    iconSize: [box, box],
    iconAnchor: [box / 2, box / 2]
  });
}

function visibleFactionGlow(faction) {
  const onlyFaction = zoneFaction();
  if (onlyFaction) {
    return onlyFaction;
  }
  if (faction === "shared") {
    if (state.filters.imperial && state.filters.republic) {
      return "shared";
    }
    if (state.filters.imperial) {
      return "imperial";
    }
    if (state.filters.republic) {
      return "republic";
    }
    return "";
  }
  return faction;
}

function glowClassForFaction(faction) {
  const visibleFaction = visibleFactionGlow(faction);
  if (visibleFaction === "imperial" || visibleFaction === "republic" || visibleFaction === "shared") {
    return visibleFaction;
  }
  return "";
}

function markerFillCss(colors) {
  const safeColors = colors.map((color) => escapeHtml(color)).filter(Boolean);
  if (safeColors.length <= 1) {
    return `background:${safeColors[0] || "#ffffff"};`;
  }
  const slice = 100 / safeColors.length;
  const stops = safeColors
    .map((color, index) => `${color} ${index * slice}% ${(index + 1) * slice}%`)
    .join(", ");
  return `background:conic-gradient(${stops});`;
}

function createPoiIcon(colors, size, overlay) {
  const fillCss = markerFillCss(Array.isArray(colors) ? colors : [colors]);
  if (overlay) {
    const box = MAPNOTE_ICON_MAX + 12;
    return L.divIcon({
      className: "poi-icon poi-icon-overlay",
      html: `<div class="poi-marker poi-marker-overlay" style="width:${box}px;height:${box}px;"><span class="poi-ring"><span class="poi-ring-band" style="${fillCss}"></span></span></div>`,
      iconSize: [box, box],
      iconAnchor: [box / 2, box / 2]
    });
  }

  const box = Math.max(22, size * 2 + 12);
  return L.divIcon({
    className: "poi-icon",
    html: `<div class="poi-marker" style="width:${box}px;height:${box}px;"><span class="poi-dot" style="width:${size * 2}px;height:${size * 2}px;${fillCss}"></span></div>`,
    iconSize: [box, box],
    iconAnchor: [box / 2, box / 2]
  });
}

function createGlowIcon(faction, overlay) {
  const glowClass = glowClassForFaction(faction);
  if (!glowClass) {
    return null;
  }
  // Large enough that the center-softening mask does not clip the outer blur.
  const box = overlay ? 84 : 56;
  const softClass = glowClass === "shared" ? "" : " poi-marker-soft";
  const glowBgHtml = `<span class="poi-glow poi-glow-bg ${glowClass}"></span>`;
  return L.divIcon({
    className: "poi-icon poi-icon-glow",
    html: `<div class="poi-marker${overlay ? " poi-marker-overlay" : ""}${softClass}" style="width:${box}px;height:${box}px;">${glowBgHtml}<span class="poi-glow ${glowClass}"></span></div>`,
    iconSize: [box, box],
    iconAnchor: [box / 2, box / 2]
  });
}

function createPopupHtml(markerDef, zoneAssetBase) {
  const x10 = Number(markerDef.coord[0]);
  const y10 = Number(markerDef.coord[1]);
  const name = escapeHtml(markerDef.name || markerDef.id || "Marker");

  const markerImage = String(markerDef.image ?? "").trim();
  const markerLink = String(markerDef.link ?? "").trim();
  const imageUrl = markerImage ? resolveAssetUrl(zoneAssetBase, markerImage) : "";

  let mediaHtml = "";
  if (imageUrl) {
    mediaHtml += `<div class="popup-image-wrap"><img src="${escapeHtml(imageUrl)}" alt="${name}" class="popup-image" /></div>`;
  }
  if (markerLink) {
    const safeLink = escapeHtml(markerLink);
    mediaHtml += `<div class="popup-link-wrap"><a href="${safeLink}" target="_blank" rel="noopener noreferrer">${safeLink}</a></div>`;
  }

  return `
    <div class="popup-content">
      <div class="popup-title">${name}</div>
      <div class="popup-coords">x: ${x10}, y: ${y10}</div>
      ${mediaHtml}
    </div>
  `;
}

function markerDisplayName(markerDef) {
  return markerDef.name || markerDef.id || "Marker";
}

function uniqueEntryNames(entries) {
  const names = [];
  const seen = new Set();
  for (const entry of entries) {
    const name = markerDisplayName(entry.markerDef);
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}

function createGroupPopupHtml(markers) {
  const items = uniqueEntryNames(markers)
    .map((name) => `<div>${escapeHtml(name)}</div>`)
    .join("");
  return `
    <div class="popup-content">
      <div class="popup-title">Multiple</div>
      ${items}
    </div>
  `;
}

function coordGroupKey(coord) {
  return `${Number(coord[0]).toFixed(4)},${Number(coord[1]).toFixed(4)}`;
}

function addGroupedEntries(groups, key, entry, extra) {
  if (!groups.has(key)) {
    groups.set(key, { entries: [], ...extra });
  }
  groups.get(key).entries.push(entry);
}

function addEntriesMarker(latLng, entries, overlay) {
  const first = entries[0];
  const names = uniqueEntryNames(entries);
  const multiple = names.length > 1;
  addContentMarker(latLng, {
    colors: combinedColors(entries),
    size: Number(first.layerDef.marker?.size || 5),
    faction: combinedFaction(entries),
    overlay,
    label: multiple ? "Multiple" : names[0],
    showLabels: entries.some((entry) => entry.layerDef.showLabels),
    popupHtml: multiple
      ? createGroupPopupHtml(entries)
      : createPopupHtml(first.markerDef, state.zoneAssetBase)
  });
}

function layerCatalog() {
  const byId = new Map(state.contentLayers.map((layer) => [layer.id, layer]));
  const catalog = STANDARD_LAYERS.map((standard) => {
    const existing = byId.get(standard.id);
    return existing || {
      id: standard.id,
      name: standard.name,
      marker: { type: "circle", size: 5, color: standard.color },
      showLabels: true,
      markers: []
    };
  });
  for (const layer of state.contentLayers) {
    if (!STANDARD_LAYERS.some((standard) => standard.id === layer.id)) {
      catalog.push(layer);
    }
  }
  return catalog;
}

function createLayerControl() {
  const LayerControl = L.Control.extend({
    options: { position: "topright" },
    onAdd() {
      const container = L.DomUtil.create("div", "swtor-control layer-panel");
      const catalog = layerCatalog();
      const extraRows = catalog
        .filter((layer) => !STANDARD_LAYERS.some((standard) => standard.id === layer.id))
        .map((layer) => layerToggleHtml(layer))
        .join("");
      const factionSection = zoneShowsFactionFilter()
        ? `
          <div class="layers-section">
            <label><input type="checkbox" class="filter-faction" data-faction="imperial" ${state.filters.imperial ? "checked" : ""} /> Imperial</label>
            <label><input type="checkbox" class="filter-faction" data-faction="republic" ${state.filters.republic ? "checked" : ""} /> Republic</label>
          </div>`
        : "";
      container.innerHTML = `
        <button type="button" class="layers-btn" aria-expanded="false">Layers</button>
        <div class="layers-menu" hidden>
          ${factionSection}
          <div class="layers-section">
            ${STANDARD_LAYERS.filter((layer) => state.contentLayers.some((loaded) => loaded.id === layer.id)).map((layer) => layerToggleHtml(catalog.find((entry) => entry.id === layer.id) || layer)).join("")}
            ${extraRows}
          </div>
          ${zoneShowsModeFilter() ? `
          <div class="layers-section">
            <label><input type="radio" name="map-mode" class="filter-mode" value="normal" ${state.filters.mode === "normal" ? "checked" : ""} /> Normal</label>
            <label><input type="radio" name="map-mode" class="filter-mode" value="classic" ${state.filters.mode === "classic" ? "checked" : ""} /> Classic Venture</label>
            <label><input type="radio" name="map-mode" class="filter-mode" value="expert" ${state.filters.mode === "expert" ? "checked" : ""} /> Expert Venture</label>
          </div>` : ""}
        </div>
      `;
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);

      const button = container.querySelector(".layers-btn");
      const menu = container.querySelector(".layers-menu");
      button.addEventListener("click", () => {
        const open = menu.hasAttribute("hidden");
        if (open) {
          menu.removeAttribute("hidden");
        } else {
          menu.setAttribute("hidden", "");
        }
        button.setAttribute("aria-expanded", open ? "true" : "false");
      });

      container.querySelectorAll(".filter-faction").forEach((input) => {
        input.addEventListener("change", () => {
          state.filters[input.dataset.faction] = input.checked;
          updateLayerVisibility();
        });
      });
      container.querySelectorAll(".filter-layer").forEach((input) => {
        input.addEventListener("change", () => {
          state.filters.layers[input.dataset.layerId] = input.checked;
          updateLayerVisibility();
        });
      });
      container.querySelectorAll(".filter-mode").forEach((input) => {
        input.addEventListener("change", () => {
          if (input.checked) {
            state.filters.mode = input.value;
            updateLayerVisibility();
          }
        });
      });
      return container;
    }
  });

  map.addControl(new LayerControl());
}

function layerToggleHtml(layer) {
  const color = escapeHtml(layer.marker?.color || layer.color || "#ffffff");
  const name = escapeHtml(layer.name || layer.id || "Layer");
  const checked = layerEnabled(layer.id) ? "checked" : "";
  return `
    <label class="legend-row">
      <input type="checkbox" class="filter-layer" data-layer-id="${escapeHtml(layer.id || "")}" ${checked} />
      <span class="legend-swatch" style="background:${color}"></span>
      <span class="legend-name">${name}</span>
    </label>
  `;
}

function standardLayerDef(layerId) {
  return STANDARD_LAYERS.find((layer) => layer.id === layerId) || null;
}

async function loadContentLayers(zoneAssetBase) {
  state.contentLayers = [];
  try {
    const response = await fetch(`${zoneAssetBase}/layers.json`);
    if (!response.ok) {
      console.warn("layers.json not found or unavailable, skipping layers overlay.");
      return;
    }

    const data = await response.json();
    const layers = Array.isArray(data.layers) ? data.layers : [];

    for (const layerDef of layers) {
      const markerType = layerDef.marker?.type || "circle";
      if (markerType !== "circle") {
        console.warn(`Unsupported marker type '${markerType}' for layer '${layerDef.id}'.`);
        continue;
      }

      const layerId = String(layerDef.id || "");
      const standard = standardLayerDef(layerId);
      const markerColor = String(layerDef.marker?.color || standard?.color || "#ffffff");
      const markers = Array.isArray(layerDef.markers) ? layerDef.markers : [];
      if (!(layerId in state.filters.layers)) {
        state.filters.layers[layerId] = parseBooleanParam(layerId, layerDef.enabled === true);
      }

      state.contentLayers.push({
        id: layerId,
        name: String(layerDef.name || standard?.name || layerId || "Layer"),
        marker: {
          type: "circle",
          size: Number(layerDef.marker?.size || 5),
          color: markerColor
        },
        showLabels: layerDef.show_labels === true,
        markers: markers.filter((markerDef) => Array.isArray(markerDef.coord) && markerDef.coord.length >= 2)
      });
    }
  } catch (error) {
    console.warn("Failed to load layers.json, skipping content layers:", error);
  }
}

function interiorIdOf(markerDef) {
  return String(markerDef.interior || "").trim();
}

function resolveInteriorId(interiorId) {
  const id = String(interiorId || "").trim();
  if (!id || id === "outdoor") {
    return id;
  }
  for (const layerDef of state.interiorLayers) {
    if (layerDef.interior === id) {
      return id;
    }
  }
  for (const layerDef of state.interiorLayers) {
    if (layerDef.name === id) {
      return String(layerDef.interior || id);
    }
  }
  return id;
}

function firstHopToward(fromView, targetView) {
  const startView = resolveInteriorId(fromView);
  const goalView = resolveInteriorId(targetView) || "outdoor";
  if (!startView || !goalView || startView === goalView || startView === "outdoor") {
    return null;
  }

  const links = state.mapnoteMarkers.filter((entry) => {
    if (entry.type !== "maplink" && entry.type !== "elevator") {
      return false;
    }
    const view = resolveInteriorId(entry.view || "outdoor") || "outdoor";
    const nextView = entry.targetView ? (resolveInteriorId(entry.targetView) || "outdoor") : "";
    return Boolean(view) && Boolean(nextView);
  });

  const previous = { [startView]: null };
  const queue = [startView];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const link of links) {
      if ((resolveInteriorId(link.view || "outdoor") || "outdoor") !== current) {
        continue;
      }
      const nextView = resolveInteriorId(link.targetView) || "outdoor";
      if (Object.prototype.hasOwnProperty.call(previous, nextView)) {
        continue;
      }
      previous[nextView] = { from: current, link };
      if (nextView === goalView) {
        let hop = previous[nextView];
        while (hop && hop.from !== startView) {
          hop = previous[hop.from];
        }
        return hop ? hop.link : null;
      }
      queue.push(nextView);
    }
  }
  return null;
}

function groupKeyForAnchor(anchor, interiorId) {
  if (anchor?.position) {
    return `${anchor.position[0].toFixed(4)},${anchor.position[1].toFixed(4)}`;
  }
  return `interior:${interiorId}`;
}

function combinedFaction(entries) {
  const factions = new Set(entries.map((entry) => markerFactions(entry.markerDef)).filter(Boolean));
  if (factions.has("shared") || (factions.has("imperial") && factions.has("republic"))) {
    return "shared";
  }
  if (factions.has("imperial")) {
    return "imperial";
  }
  if (factions.has("republic")) {
    return "republic";
  }
  return "";
}

function combinedColors(entries) {
  const colors = [];
  const seen = new Set();
  const ordered = [];
  for (const standard of STANDARD_LAYERS) {
    for (const entry of entries) {
      if (entry.layerDef.id === standard.id) {
        ordered.push(entry);
      }
    }
  }
  for (const entry of entries) {
    if (!STANDARD_LAYERS.some((standard) => standard.id === entry.layerDef.id)) {
      ordered.push(entry);
    }
  }
  for (const entry of ordered) {
    const color = String(entry.layerDef.marker.color || "");
    if (!color || seen.has(color)) {
      continue;
    }
    seen.add(color);
    colors.push(color);
  }
  return colors;
}

function addContentMarker(latLng, options) {
  const glowIcon = createGlowIcon(options.faction, options.overlay);
  if (glowIcon) {
    const glowMarker = L.marker(latLng, {
      icon: glowIcon,
      pane: "glowPane",
      interactive: false,
      keyboard: false
    });
    state.contentGroup.addLayer(glowMarker);
  }

  const marker = L.marker(latLng, {
    icon: createPoiIcon(options.colors, options.size, options.overlay),
    pane: options.overlay ? "poiOverlayPane" : "contentPane",
    interactive: !options.overlay,
    keyboard: !options.overlay,
    title: options.label
  });
  if (!options.overlay && options.popupHtml) {
    marker.bindPopup(options.popupHtml);
  }
  if (options.showLabels && options.label) {
    marker.bindTooltip(options.label, {
      permanent: true,
      direction: "top",
      className: "marker-label",
      offset: [0, options.overlay ? -(MAPNOTE_ICON_MAX / 2) : -options.size]
    });
  }
  state.contentGroup.addLayer(marker);
}

function renderContentMarkers() {
  state.contentGroup.clearLayers();
  const interiorView = isInteriorView();
  const outdoorOrWorld = !interiorView;
  const outdoorGroups = new Map();
  const interiorGroups = new Map();
  const entranceGroups = new Map();
  const interiorHopGroups = new Map();

  for (const layerDef of layerCatalog()) {
    for (const markerDef of layerDef.markers) {
      if (!markerVisible(layerDef, markerDef)) {
        continue;
      }
      const interiorId = resolveInteriorId(interiorIdOf(markerDef));
      const entry = { layerDef, markerDef };
      if (interiorView) {
        if (interiorId === state.activeView) {
          addGroupedEntries(interiorGroups, coordGroupKey(markerDef.coord), entry);
          continue;
        }
        const hopTarget = interiorId || "outdoor";
        const hop = firstHopToward(state.activeView, hopTarget);
        if (hop?.position) {
          addGroupedEntries(interiorHopGroups, groupKeyForAnchor(hop, hopTarget), entry, { hop, interiorId: hopTarget });
        }
        continue;
      }

      if (!interiorId) {
        addGroupedEntries(outdoorGroups, coordGroupKey(markerDef.coord), entry);
        continue;
      }

      if (!outdoorOrWorld) {
        continue;
      }
      const anchor = state.interiorAnchorById[interiorId] || state.interiorAnchorById[interiorIdOf(markerDef)];
      addGroupedEntries(entranceGroups, groupKeyForAnchor(anchor, interiorId), entry, { anchor, interiorId });
    }
  }

  for (const group of outdoorGroups.values()) {
    addEntriesMarker(markerCoordsToLatLng(group.entries[0].markerDef.coord), group.entries, false);
  }
  for (const group of interiorGroups.values()) {
    addEntriesMarker(markerCoordsToLatLng(group.entries[0].markerDef.coord), group.entries, false);
  }

  const showLinkCircle = !isWorldView() && linksVisible();
  for (const group of entranceGroups.values()) {
    const first = group.entries[0];
    const latLng = group.anchor?.position
      ? mapnotePositionToLatLng(group.anchor.position)
      : markerCoordsToLatLng(first.markerDef.coord);
    addEntriesMarker(latLng, group.entries, showLinkCircle);
  }
  for (const group of interiorHopGroups.values()) {
    addEntriesMarker(mapnotePositionToLatLng(group.hop.position), group.entries, true);
  }

  if (state.contentGroup.getLayers().length > 0) {
    state.contentGroup.addTo(map);
  } else {
    map.removeLayer(state.contentGroup);
  }
}

function unionLayerBounds(layerDefs) {
  let combined = null;
  for (const layerDef of layerDefs) {
    if (!combined) {
      combined = L.latLngBounds(layerDef.bounds.getSouthWest(), layerDef.bounds.getNorthEast());
    } else {
      combined.extend(layerDef.bounds);
    }
  }
  return combined;
}

function outdoorSurfaceLayers() {
  return state.outdoorLayers.length > 0 ? state.outdoorLayers : state.worldLayers;
}

function boundsForView(viewId) {
  const layers = viewId === "outdoor"
    ? outdoorSurfaceLayers()
    : state.interiorLayers.filter((layerDef) => layerDef.interior === viewId);
  return unionLayerBounds(layers);
}

function initialFitBounds() {
  if (state.worldLayers.length > 0) {
    return unionLayerBounds(state.worldLayers);
  }
  return boundsForView("outdoor") || unionLayerBounds(state.interiorLayers);
}

function outdoorMaxBounds() {
  const layers = state.worldLayers.concat(state.outdoorLayers);
  return unionLayerBounds(layers.length > 0 ? layers : state.interiorLayers);
}

function targetLatLng(targetPosition) {
  if (!Array.isArray(targetPosition) || targetPosition.length < 2) {
    return null;
  }
  const x = Number(targetPosition[0]);
  const z = Number(targetPosition[1]);
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return null;
  }
  return mapnotePositionToLatLng(targetPosition);
}

function elevatorArrivalOutsideView(targetPosition) {
  const arrival = targetLatLng(targetPosition);
  return Boolean(arrival) && !map.getBounds().contains(arrival);
}

function maxBoundsForView(nextView) {
  const viewBounds = boundsForView(nextView);
  if (!viewBounds) {
    return null;
  }
  if (nextView !== "outdoor") {
    return viewBounds.pad(0.45);
  }
  return (outdoorMaxBounds() || viewBounds).pad(0.35);
}

function openView(targetView, targetPosition, options = {}) {
  const nextView = targetView || "outdoor";
  const preserveView = options.preserveView === true;
  const recenter = options.recenter === true;
  const previousCenter = map.getCenter();
  const previousZoom = map.getZoom();
  const previousBounds = map.getBounds();

  state.activeView = nextView;
  applyMinZoomForView();
  updateLayerVisibility();

  let maxBounds = maxBoundsForView(nextView);
  if (preserveView && maxBounds) {
    maxBounds = maxBounds.extend(previousBounds);
  }

  const nextZoom = Math.max(map.getMinZoom(), previousZoom);
  if (preserveView) {
    if (maxBounds) {
      map.setMaxBounds(maxBounds);
    }
    map.setView(previousCenter, nextZoom, { animate: false });
    return;
  }

  if (recenter) {
    const arrival = targetLatLng(targetPosition) || previousCenter;
    map.setView(arrival, nextZoom, { animate: false });
    if (maxBounds) {
      map.setMaxBounds(maxBounds);
    }
    map.setView(arrival, nextZoom, { animate: false });
    return;
  }

  if (maxBounds) {
    map.setMaxBounds(maxBounds);
  }
}

function buildInteriorAnchors(entries) {
  const links = entries.filter((entry) => (entry.type === "maplink" || entry.type === "elevator") && entry.targetView);
  const anchors = {};

  for (const link of links) {
    if (link.view === "outdoor" && link.targetView !== "outdoor" && !anchors[link.targetView]) {
      anchors[link.targetView] = { position: link.position, view: link.view };
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const link of links) {
      if (link.view !== "outdoor" && link.targetView && link.targetView !== "outdoor" && anchors[link.view] && !anchors[link.targetView]) {
        anchors[link.targetView] = anchors[link.view];
        changed = true;
      }
    }
  }
  return anchors;
}

async function loadMapnotes(zoneAssetBase) {
  try {
    const response = await fetch(`${zoneAssetBase}/mapnotes.json`, { cache: "no-store" });
    if (!response.ok) {
      console.warn("mapnotes.json not found or unavailable, skipping mapnotes overlay.");
      return;
    }

    const data = await response.json();
    const entries = Array.isArray(data) ? data : [];

    state.mapnoteGroup.clearLayers();
    state.mapnoteMarkers = [];

    for (const entry of entries) {
      const pos = entry.position;
      if (!Array.isArray(pos) || pos.length < 2) {
        continue;
      }
      const x = Number(pos[0]);
      const z = Number(pos[1]);
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        continue;
      }

      const type = String(entry.type || "maplink");
      const angle = Number.isFinite(Number(entry.angle)) ? Number(entry.angle) : 0;
      const view = String(entry.view || "outdoor");
      const targetView = entry.target_view ? String(entry.target_view) : "";
      const name = String(entry.display_name || entry.name || "");

      const latLng = mapnotePositionToLatLng(pos);
      const icon = createMapnoteIcon(type, angle);
      const marker = L.marker(latLng, {
        icon,
        pane: "contentPane",
        interactive: true,
        title: name || type
      });

      const label = name || "Mapnote";
      const debug = state.showZoomDebug;
      const coordSubtitle = `x: ${Math.round(x)}, y: ${Math.round(z)}`;

      let popupHtml = `<div class="popup-content"><div class="popup-title">${escapeHtml(label)}</div>`;
      if (type === "quicktravel") {
        const details = [];
        if (entry.faction) {
          details.push(String(entry.faction));
        }
        if (entry.venture === true) {
          details.push("venture");
        }
        if (details.length > 0) {
          popupHtml += `<div class="popup-coords">${escapeHtml(details.join(" · "))}</div>`;
        }
      }
      if (debug && targetView) {
        popupHtml += `<div class="popup-coords">to ${escapeHtml(targetView)}</div>`;
      }
      if (debug) {
        popupHtml += `<div class="popup-coords">${escapeHtml(coordSubtitle)}</div>`;
      }
      popupHtml += `</div>`;
      marker.bindPopup(popupHtml);

      if ((type === "maplink" || type === "elevator") && targetView) {
        marker.on("click", () => {
          if (state.zoneSlug === "crash_site_outpost" && type === "maplink") {
            openView(targetView, entry.target_position, { recenter: true });
            return;
          }
          if (type === "elevator" && elevatorArrivalOutsideView(entry.target_position)) {
            openView(targetView, entry.target_position, { recenter: true });
            return;
          }
          openView(targetView, entry.target_position, { preserveView: true });
        });
      }

      state.mapnoteMarkers.push({
        marker,
        view,
        type,
        targetView,
        position: [x, z],
        faction: normalizeFaction(entry.faction),
        venture: entry.venture === true
      });
      state.mapnoteGroup.addLayer(marker);
    }

    state.interiorAnchorById = buildInteriorAnchors(state.mapnoteMarkers);
  } catch (error) {
    console.warn("Failed to load mapnotes.json, skipping mapnotes overlay:", error);
  }
}

function applyDefaultWorldView() {
  state.activeView = "outdoor";
  applyMinZoomForView();
  updateLayerVisibility();

  const fitBounds = initialFitBounds();
  const maxBounds = outdoorMaxBounds() || fitBounds;
  if (!fitBounds || !maxBounds) {
    return;
  }

  map.setMaxBounds(maxBounds.pad(0.35));
  map.fitBounds(fitBounds, { padding: [20, 20], animate: false });
  if (Number.isFinite(state.defaultZoom)) {
    map.setZoom(state.defaultZoom, { animate: false });
  } else if (hasWorldMap() && map.getZoom() > state.regionZoomThreshold) {
    map.setZoom(state.regionZoomThreshold, { animate: false });
  }
  applyMinZoomForView();
}

function createHomeControl(title, onHome) {
  const zoomContainer = document.querySelector(".leaflet-control-zoom");
  if (!zoomContainer || zoomContainer.querySelector(".home-btn")) {
    return;
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "home-btn";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.textContent = "⌂";
  L.DomEvent.disableClickPropagation(button);
  L.DomEvent.on(button, "click", onHome);
  zoomContainer.appendChild(button);
}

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

function createFullscreenControl() {
  const zoomContainer = document.querySelector(".leaflet-control-zoom");
  if (!zoomContainer || zoomContainer.querySelector(".fullscreen-btn")) {
    return;
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "fullscreen-btn";
  button.title = "Toggle fullscreen";
  button.textContent = "⛶";
  L.DomEvent.disableClickPropagation(button);
  L.DomEvent.on(button, "click", async () => {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  });
  zoomContainer.appendChild(button);
}

function showStatus(message) {
  const banner = document.createElement("div");
  banner.className = "status-banner";
  banner.textContent = message;
  document.body.appendChild(banner);
  return banner;
}

/** Link to a zone, or to the galaxy map without a slug. Filter defaults in the URL carry over. */
function viewerUrl(zoneSlug) {
  const params = new URLSearchParams(window.location.search);
  params.delete("zone");
  params.delete("zoom");
  if (zoneSlug) {
    params.set("zone", zoneSlug);
  }
  const query = params.toString();
  return query ? `?${query}` : window.location.pathname;
}

function createGalaxyControl() {
  const GalaxyControl = L.Control.extend({
    options: { position: "bottomleft" },
    onAdd() {
      const link = L.DomUtil.create("a", "galaxy-btn");
      link.href = viewerUrl("");
      link.title = "Galaxy map";
      link.setAttribute("aria-label", "Galaxy map");
      link.innerHTML = `<img src="${GALAXY_ASSET_BASE}/ico_galaxymap.png" alt="" />`;
      L.DomEvent.disableClickPropagation(link);
      return link;
    }
  });
  map.addControl(new GalaxyControl());
}

/** Galaxy coordinates are pixels of the in-game galaxy map: x to the right, y down. */
function galaxyBounds(bounds) {
  const [[minX, minY], [maxX, maxY]] = bounds;
  return L.latLngBounds(L.latLng(-maxY, minX), L.latLng(-minY, maxX));
}

function createPlanetIcon(planet) {
  const single = planet.zones.length === 1;
  const tag = single ? "a" : "button";
  const attributes = single
    ? `href="${escapeHtml(viewerUrl(planet.zones[0].slug))}"`
    : `type="button" aria-haspopup="true"`;
  const image = resolveAssetUrl(GALAXY_ASSET_BASE, planet.icon);
  return L.divIcon({
    className: "planet-icon",
    html: `<${tag} class="planet" ${attributes}><img class="planet-img" src="${escapeHtml(image)}" alt="" draggable="false" /><span class="planet-label planet-label-${escapeHtml(planet.label || "top")}">${escapeHtml(planet.name)}</span></${tag}>`,
    iconSize: [0, 0]
  });
}

function planetChooserHtml(planet) {
  const links = planet.zones
    .map((zone) => `<a class="planet-choice" href="${escapeHtml(viewerUrl(zone.slug))}">${escapeHtml(zone.name)}</a>`)
    .join("");
  return `<div class="popup-title">${escapeHtml(planet.name)}</div><div class="planet-choices">${links}</div>`;
}

function addPlanet(planet) {
  const marker = L.marker(galaxyToLatLng(planet.position), {
    icon: createPlanetIcon(planet),
    pane: "contentPane",
    keyboard: false,
    riseOnHover: true
  });
  if (planet.zones.length > 1) {
    marker.bindPopup(planetChooserHtml(planet), { className: "planet-popup", minWidth: 0 });
  }
  marker.addTo(map);
  marker.getElement().addEventListener("click", (event) => {
    if (!map.dragging.moved()) {
      return;
    }
    // Leaflet keeps reporting the last drag until the next mouse press. Keyboard clicks
    // (detail 0) still count; a click that ends a drag must not follow the link.
    if (event.detail === 0) {
      marker.openPopup();
    } else {
      event.preventDefault();
    }
  });
}

function galaxyToLatLng(position) {
  return L.latLng(-Number(position[1]), Number(position[0]));
}

function updatePlanetSize() {
  const size = PLANET_BASE_SIZE * 2 ** (map.getZoom() * PLANET_ZOOM_GROWTH);
  map.getContainer().style.setProperty("--planet-size", `${size.toFixed(1)}px`);
}

async function loadGalaxy() {
  const status = showStatus("Loading galaxy map");
  try {
    const response = await fetch(`${GALAXY_ASSET_BASE}/galaxy.json`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error("Could not load galaxy.json");
    }
    const galaxy = await response.json();
    const viewBounds = galaxyBounds(galaxy.view_bounds);
    const padding = L.point(GALAXY_FIT_PADDING, GALAXY_FIT_PADDING);

    // Fractional zoom lets the whole galaxy fill the window at any size.
    map.options.zoomSnap = 0;

    const galaxyFitZoom = () => {
      const available = map.getSize().subtract(padding.multiplyBy(2));
      const width = viewBounds.getEast() - viewBounds.getWest();
      const height = viewBounds.getNorth() - viewBounds.getSouth();
      const scale = Math.max(0.01, Math.min(available.x / width, available.y / height));
      return Math.log2(scale);
    };
    const fitGalaxy = () => {
      const fitZoom = galaxyFitZoom();
      map.options.minZoom = fitZoom;
      map.options.maxZoom = fitZoom + GALAXY_ZOOM_LEVELS;
      map.setView(viewBounds.getCenter(), fitZoom, { animate: false });
    };
    fitGalaxy();
    updatePlanetSize();
    map.on("zoom", updatePlanetSize);
    map.on("resize", () => {
      // Keep the current view when zoomed in; otherwise keep the whole galaxy in the window.
      const wasFitted = map.getZoom() <= map.getMinZoom() + 0.01;
      const fitZoom = galaxyFitZoom();
      if (wasFitted || map.getZoom() < fitZoom) {
        fitGalaxy();
      } else {
        map.setMinZoom(fitZoom);
        map.setMaxZoom(fitZoom + GALAXY_ZOOM_LEVELS);
      }
    });

    galaxy.layers.forEach((layerDef, index) => {
      const bounds = galaxyBounds(layerDef.bounds);
      const overlay = L.imageOverlay(resolveAssetUrl(GALAXY_ASSET_BASE, layerDef.image), bounds, { zIndex: index + 1 });
      overlay.addTo(map);
      if (layerDef.blend) {
        overlay.getElement().style.mixBlendMode = layerDef.blend;
      }
    });
    map.setMaxBounds(galaxyBounds(galaxy.max_bounds));

    for (const planet of galaxy.planets) {
      if (planet.hidden !== true && planet.zones.length > 0) {
        addPlanet(planet);
      }
    }

    if (state.requestedZoom !== null) {
      map.setZoom(Math.max(map.getMinZoom(), state.requestedZoom), { animate: false });
    }

    createZoomDebugControl();
    createHomeControl("Whole galaxy", fitGalaxy);
    createFullscreenControl();
    map.on("zoomend", updateZoomDebugValue);
    updateZoomDebugValue();
    status.remove();
  } catch (error) {
    status.textContent = error.message;
    console.error(error);
  }
}

async function loadZone() {
  const status = showStatus(`Loading zone: ${state.zoneSlug}`);
  applyZoneFactionFilters();
  createGalaxyControl();
  try {
    const zoneAssetBase = `assets/${state.zoneSlug}`;
    state.zoneAssetBase = zoneAssetBase;
    const response = await fetch(`${zoneAssetBase}/zone.json`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Could not load zone.json for "${state.zoneSlug}"`);
    }

    const zoneData = await response.json();
    state.regionZoomThreshold = Number(zoneData.region_zoom_threshold ?? 0);
    state.linkZoomThreshold = Number(
      zoneData.link_zoom_threshold ?? zoneData.region_zoom_threshold ?? 0
    );
    if (Object.prototype.hasOwnProperty.call(zoneData, "world_map")) {
      state.worldMapName = zoneData.world_map ? String(zoneData.world_map) : "";
    } else {
      state.worldMapName = "world_map";
    }
    state.worldMapUnderlay = zoneData.world_map_underlay === true;

    const maps = Array.isArray(zoneData.maps) ? zoneData.maps : [];
    if (maps.length === 0) {
      throw new Error("zone.json has no maps.");
    }

    for (const mapDef of maps) {
      if (mapDef.hidden === true) {
        continue;
      }

      const imagePath = String(mapDef.image || "");
      const imageUrl = /^(https?:)?\/\//.test(imagePath)
        ? imagePath
        : `${zoneAssetBase}/${imagePath.replace(/^\/+/, "")}`;
      const bounds = toLeafletBounds(mapDef.bounds);
      const overlay = L.imageOverlay(imageUrl, bounds, {
        opacity: 1
      });
      const role = String(mapDef.role || (mapDef.name === state.worldMapName ? "world" : "outdoor"));
      overlay.setZIndex(
        role === "world" || (state.worldMapName && mapDef.name === state.worldMapName)
          ? 200
          : 1000 + Number(mapDef.draw_priority || 0)
      );
      const layerDef = {
        name: mapDef.name,
        layer: overlay,
        role,
        interior: mapDef.interior || null,
        bounds
      };

      if (role === "world" || (state.worldMapName && mapDef.name === state.worldMapName)) {
        state.worldLayers.push(layerDef);
      } else if (role === "interior") {
        state.interiorLayers.push(layerDef);
      } else {
        state.outdoorLayers.push(layerDef);
      }
    }

    state.outdoorLayers.sort((a, b) => a.name.localeCompare(b.name));
    state.activeView = "outdoor";

    const fitBounds = initialFitBounds();
    const maxBounds = outdoorMaxBounds() || fitBounds;
    if (!fitBounds || !maxBounds) {
      throw new Error("zone.json has no visible map bounds.");
    }
    const zoneDefaultZoom = Number(zoneData.default_zoom);
    state.defaultZoom = Number.isFinite(zoneDefaultZoom) ? zoneDefaultZoom : null;
    applyDefaultWorldView();
    if (state.requestedZoom !== null) {
      map.setZoom(Math.max(map.getMinZoom(), state.requestedZoom));
    }

    createCoordsControl();
    createZoomDebugControl();
    createHomeControl("World map", applyDefaultWorldView);
    createFullscreenControl();
    await loadMapnotes(zoneAssetBase);
    await loadContentLayers(zoneAssetBase);
    createLayerControl();

    map.on("zoomend", () => {
      updateLayerVisibility();
      updateZoomDebugValue();
    });
    map.on("mousemove", (event) => {
      const x = event.latlng.lng;
      const y = event.latlng.lat;
      const coordsValue = document.getElementById("coordsValue");
      if (coordsValue) {
        coordsValue.textContent = `x: ${formatCoord(x)} | y: ${formatCoord(-y)}`;
      }
    });

    updateLayerVisibility();
    updateZoomDebugValue();
    status.remove();
  } catch (error) {
    status.textContent = error.message;
    console.error(error);
  }
}

if (state.zoneSlug === GALAXY_SLUG) {
  loadGalaxy();
} else {
  loadZone();
}
