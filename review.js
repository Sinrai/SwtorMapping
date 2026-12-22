const map = L.map("map", {
  crs: L.CRS.Simple,
  zoomControl: false,
  minZoom: -2
});
L.control.zoom({ position: "bottomright" }).addTo(map);
enableFixedWheelZoom(map);

const state = {
  candidates: [],
  decisions: {},
  zones: {},
  zoneFilter: "all",
  statusFilter: "pending",
  currentKey: "",
  mode: "before",
  showWorldMap: true,
  includeAccepted: true,
  layers: [],
  outline: null,
  fittedKey: ""
};

const zoneSelect = document.getElementById("zoneSelect");
const statusFilter = document.getElementById("statusFilter");
const itemList = document.getElementById("itemList");
const progressText = document.getElementById("progressText");
const currentName = document.getElementById("currentName");
const currentMeta = document.getElementById("currentMeta");
const currentNote = document.getElementById("currentNote");
const statusText = document.getElementById("statusText");
const modeBadge = document.getElementById("modeBadge");
const beforeBtn = document.getElementById("beforeBtn");
const afterBtn = document.getElementById("afterBtn");
const worldMapToggle = document.getElementById("worldMapToggle");
const acceptedToggle = document.getElementById("acceptedToggle");

function candidateKey(candidate) {
  return `${candidate.zone}/${candidate.map}`;
}

function toLeafletBounds(bounds) {
  const [[minX, minY], [maxX, maxY]] = bounds;
  return L.latLngBounds(L.latLng(minY, minX), L.latLng(maxY, maxX));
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

function decisionFor(candidate) {
  return state.decisions[candidateKey(candidate)] || "pending";
}

function visibleCandidates() {
  return state.candidates.filter((candidate) => {
    if (state.zoneFilter !== "all" && candidate.zone !== state.zoneFilter) {
      return false;
    }
    if (state.statusFilter !== "all" && decisionFor(candidate) !== state.statusFilter) {
      return false;
    }
    return true;
  });
}

function currentCandidate() {
  return state.candidates.find((candidate) => candidateKey(candidate) === state.currentKey) || null;
}

function zoneData(slug) {
  return state.zones[slug];
}

function mapByName(zone, name) {
  return zone.maps.find((entry) => entry.name === name) || null;
}

function displayName(candidate) {
  const zone = zoneData(candidate.zone);
  const mapDef = zone ? mapByName(zone, candidate.map) : null;
  return (mapDef && mapDef.display_name) || candidate.map;
}

function zoneLabel(slug) {
  const zone = zoneData(slug);
  return (zone && zone.zone_name) || slug;
}

function clearLayers() {
  for (const layer of state.layers) {
    map.removeLayer(layer);
  }
  state.layers = [];
  if (state.outline) {
    map.removeLayer(state.outline);
    state.outline = null;
  }
}

function addImage(zoneSlug, mapDef, opacity) {
  const overlay = L.imageOverlay(
    `assets/${zoneSlug}/${mapDef.image}`,
    toLeafletBounds(mapDef.bounds),
    { opacity, interactive: false }
  );
  overlay.addTo(map);
  state.layers.push(overlay);
  return overlay;
}

function mapsToShow(candidate) {
  const zone = zoneData(candidate.zone);
  const names = new Set();
  if (state.showWorldMap && zone.world_map) {
    names.add(zone.world_map);
  }
  for (const mapDef of zone.maps) {
    if (!mapDef.hidden && mapDef.role === "outdoor") {
      names.add(mapDef.name);
    }
  }
  if (state.mode === "after") {
    if (state.includeAccepted) {
      for (const other of state.candidates) {
        if (other.zone === candidate.zone && decisionFor(other) === "accept") {
          names.add(other.map);
        }
      }
    }
    names.add(candidate.map);
  }
  return zone.maps.filter((mapDef) => names.has(mapDef.name));
}

function fitCandidate(candidate) {
  const zone = zoneData(candidate.zone);
  const world = zone.world_map ? mapByName(zone, zone.world_map) : null;
  const candidateMap = mapByName(zone, candidate.map);
  const bounds = world
    ? toLeafletBounds(world.bounds)
    : toLeafletBounds(candidateMap.bounds);
  map.fitBounds(bounds, { animate: false, padding: [24, 24] });
  state.fittedKey = candidateKey(candidate);
}

function renderMap() {
  const candidate = currentCandidate();
  clearLayers();
  if (!candidate) {
    return;
  }
  const zone = zoneData(candidate.zone);
  const shown = mapsToShow(candidate);
  for (const mapDef of shown) {
    const isWorld = mapDef.name === zone.world_map;
    const isCandidate = mapDef.name === candidate.map && state.mode === "after";
    addImage(candidate.zone, mapDef, isWorld ? 0.38 : 1);
    if (isCandidate) {
      state.outline = L.rectangle(toLeafletBounds(mapDef.bounds), {
        color: "#3ddc84",
        weight: 2,
        fill: false,
        interactive: false,
        className: "candidate-outline"
      }).addTo(map);
    }
  }
  if (state.fittedKey !== candidateKey(candidate)) {
    fitCandidate(candidate);
  }
}

function renderList() {
  const visible = visibleCandidates();
  itemList.innerHTML = "";
  for (const candidate of visible) {
    const button = document.createElement("button");
    const decision = decisionFor(candidate);
    button.type = "button";
    button.className = `item-row is-${decision}${candidateKey(candidate) === state.currentKey ? " is-selected" : ""}`;
    button.innerHTML = `<span class="item-name">${displayName(candidate)}</span><span class="item-meta">${zoneLabel(candidate.zone)} · ${decision}</span>`;
    button.addEventListener("click", () => selectCandidate(candidateKey(candidate)));
    itemList.appendChild(button);
  }
}

function renderInspector() {
  const candidate = currentCandidate();
  const total = state.candidates.length;
  const accepted = state.candidates.filter((entry) => decisionFor(entry) === "accept").length;
  const rejected = state.candidates.filter((entry) => decisionFor(entry) === "reject").length;
  const pending = total - accepted - rejected;
  progressText.textContent = `${pending} pending · ${accepted} accepted · ${rejected} rejected`;

  if (!candidate) {
    currentName.textContent = "No maps in this filter";
    currentMeta.textContent = "";
    currentNote.textContent = "";
    return;
  }

  currentName.textContent = displayName(candidate);
  currentMeta.textContent = `${zoneLabel(candidate.zone)} · ${candidate.map} · ${decisionFor(candidate)}`;
  currentNote.textContent = candidate.note || "";
  beforeBtn.classList.toggle("is-active", state.mode === "before");
  afterBtn.classList.toggle("is-active", state.mode === "after");
  modeBadge.textContent = state.mode === "after" ? "After" : "Before";
  modeBadge.classList.toggle("is-after", state.mode === "after");
}

function render() {
  renderList();
  renderInspector();
  renderMap();
}

function selectCandidate(key) {
  if (state.currentKey !== key) {
    state.fittedKey = "";
    state.mode = "before";
  }
  state.currentKey = key;
  render();
}

function ensureCurrentVisible() {
  const visible = visibleCandidates();
  if (visible.some((candidate) => candidateKey(candidate) === state.currentKey)) {
    return;
  }
  state.currentKey = visible[0] ? candidateKey(visible[0]) : "";
  state.fittedKey = "";
  state.mode = "before";
}

function moveSelection(step) {
  const visible = visibleCandidates();
  if (!visible.length) {
    return;
  }
  const index = visible.findIndex((candidate) => candidateKey(candidate) === state.currentKey);
  const nextIndex = index < 0 ? 0 : (index + step + visible.length) % visible.length;
  selectCandidate(candidateKey(visible[nextIndex]));
}

function setMode(mode) {
  state.mode = mode;
  renderInspector();
  renderMap();
}

async function saveDecisions() {
  const response = await fetch("/api/outdoor-review", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decisions: state.decisions })
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Could not save the review decisions.");
  }
}

async function setDecision(decision) {
  const candidate = currentCandidate();
  if (!candidate) {
    return;
  }
  state.decisions[candidateKey(candidate)] = decision;
  statusText.textContent = "Saving…";
  try {
    await saveDecisions();
    statusText.textContent = `${displayName(candidate)} ${decision === "accept" ? "accepted" : "rejected"}.`;
  } catch (error) {
    statusText.textContent = error.message;
  }
  const visible = visibleCandidates();
  if (state.statusFilter === "pending") {
    const next = visible.find((entry) => candidateKey(entry) !== state.currentKey) || visible[0];
    state.currentKey = next ? candidateKey(next) : "";
    state.fittedKey = "";
    state.mode = "before";
  }
  render();
}

function fillZoneSelect() {
  const slugs = [...new Set(state.candidates.map((candidate) => candidate.zone))];
  zoneSelect.innerHTML = `<option value="all">All zones</option>`;
  for (const slug of slugs) {
    const option = document.createElement("option");
    option.value = slug;
    option.textContent = zoneLabel(slug);
    zoneSelect.appendChild(option);
  }
}

async function loadZone(slug) {
  if (state.zones[slug]) {
    return;
  }
  const response = await fetch(`assets/${slug}/zone.json`);
  if (!response.ok) {
    throw new Error(`Could not load ${slug}.`);
  }
  state.zones[slug] = await response.json();
}

async function init() {
  const [candidateResponse, reviewResponse] = await Promise.all([
    fetch("outdoor_candidates.json"),
    fetch("/api/outdoor-review")
  ]);
  if (!candidateResponse.ok) {
    throw new Error("Could not load outdoor_candidates.json.");
  }
  const candidatePayload = await candidateResponse.json();
  state.candidates = candidatePayload.candidates || [];
  if (reviewResponse.ok) {
    const reviewPayload = await reviewResponse.json();
    state.decisions = reviewPayload.decisions || {};
  }

  const slugs = [...new Set(state.candidates.map((candidate) => candidate.zone))];
  await Promise.all(slugs.map((slug) => loadZone(slug)));
  fillZoneSelect();
  ensureCurrentVisible();
  statusText.textContent = "Ready. Space swaps before/after.";
  render();
}

zoneSelect.addEventListener("change", () => {
  state.zoneFilter = zoneSelect.value;
  ensureCurrentVisible();
  render();
});
statusFilter.addEventListener("change", () => {
  state.statusFilter = statusFilter.value;
  ensureCurrentVisible();
  render();
});
beforeBtn.addEventListener("click", () => setMode("before"));
afterBtn.addEventListener("click", () => setMode("after"));
worldMapToggle.addEventListener("change", () => {
  state.showWorldMap = worldMapToggle.checked;
  renderMap();
});
acceptedToggle.addEventListener("change", () => {
  state.includeAccepted = acceptedToggle.checked;
  renderMap();
});
document.getElementById("acceptBtn").addEventListener("click", () => setDecision("accept"));
document.getElementById("rejectBtn").addEventListener("click", () => setDecision("reject"));
document.getElementById("prevBtn").addEventListener("click", () => moveSelection(-1));
document.getElementById("nextBtn").addEventListener("click", () => moveSelection(1));

document.addEventListener("keydown", (event) => {
  if (event.target && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) {
    return;
  }
  if (event.code === "Space") {
    event.preventDefault();
    setMode(state.mode === "before" ? "after" : "before");
  } else if (event.key === "a" || event.key === "A") {
    setDecision("accept");
  } else if (event.key === "r" || event.key === "R") {
    setDecision("reject");
  } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    moveSelection(1);
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    moveSelection(-1);
  }
});

init().catch((error) => {
  statusText.textContent = error.message;
});
