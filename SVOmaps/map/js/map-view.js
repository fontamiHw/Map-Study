// Map pages: show the track, icons and points on map tiles (Leaflet).
// - "Map" uses tiles downloaded from OpenStreetMap / Esri servers.
// - "Offline" uses tiles stored on this PC in map/tile (created by create-tiles.py); its tab only
//   appears when map/tile/tiles.js lists at least one map.
// Both receive data through the "svomaps:update" event sent by js/app.js, and report clicks on points
// with a "svomaps:select" event.
(function () {
  'use strict';

  // OpenStreetMap's tile servers require a Referer header, which browsers do not send for pages
  // opened from disk (file://): they answer with "403 Access blocked" images instead of tiles.
  // Whether a server blocks such pages varies by browser and network, so pages opened from disk get
  // other street maps instead (and the user can switch between them if one is blocked too).
  const OPENED_FROM_DISK = location.protocol === 'file:';
  const OSM_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  const STREET_LAYERS = OPENED_FROM_DISK
    ? {
      'OpenStreetMap (German server)': {
        url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
        options: { maxNativeZoom: 18, attribution: `${OSM_ATTRIBUTION}, tiles by <a href="https://openstreetmap.de">openstreetmap.de</a>` },
      },
      'Streets (Esri World Street Map)': {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        options: { maxNativeZoom: 18, attribution: 'Tiles © Esri — Source: Esri and its data partners' },
      },
    }
    : {
      'OpenStreetMap': {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        options: { maxNativeZoom: 19, attribution: OSM_ATTRIBUTION },
      },
    };

  // The first entry is the default base map.
  const ONLINE_BASE_LAYERS = {
    ...STREET_LAYERS,
    'Satellite (Esri World Imagery)': {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      options: {
        maxNativeZoom: 18,
        attribution: 'Imagery © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      },
    },
  };

  const HIKING_OVERLAY = {
    url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png',
    options: {
      maxNativeZoom: 18,
      opacity: 0.8,
      attribution: 'Trails © <a href="https://hiking.waymarkedtrails.org">Waymarked Trails</a>',
    },
  };

  const OFFLINE_INDEX = 'map/tile/tiles.js';

  const OVERLAY_NAMES = { hiking: 'Marked hiking trails', icons: 'Icons', plain: 'Points without icon' };

  const SERVE_HINT = 'start <code>map\\serve.bat</code> (Windows) or <code>map/serve.sh</code> (Linux/macOS) and open <code>http://localhost:8000</code>';

  const views = [];
  let lastUpdate = null;

  /**
   * Creates a map page with its tab (inserted after `afterTab`) and section (after `afterSection`).
   * baseLayers: { name: { url, options } }, the first is the default.
   */
  function createMapView({ id, label, afterTab, afterSection, storageKey, baseLayers, hiking, hint, infoHtml, tileWarningHtml }) {
    let map = null;
    let tileLayers = {};
    let hikingLayer = null;
    let trackLayer, iconLayer, plainLayer;
    let markersByRow = new Map();
    let current = null;
    let drawnRoute = null;
    let drawnTrack = null;
    let shownSelection = null;
    let dataBounds = null;
    let fittedFileId = null;
    let hasView = false;
    let tileStats = { loaded: 0, failed: 0 };

    // -------------------------------------------------------------- page elements

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.dataset.view = id;
    tab.setAttribute('aria-pressed', 'false');
    tab.textContent = label;
    afterTab.after(tab);

    const section = document.createElement('section');
    section.id = 'view-' + id;
    section.className = 'view';
    // Lets js/app.js show this page before a KML / KMZ file is opened.
    section.dataset.standalone = '';
    section.hidden = true;
    section.innerHTML =
      `<div class="map-toolbar"><span class="hint">${hint}</span></div>` +
      `<div id="${id}-path-toolbar" class="path-toolbar"></div>` +
      `<p id="${id}-path-status" class="map-info path-status" hidden></p>` +
      (infoHtml ? `<p class="map-info">${infoHtml}</p>` : '') +
      `<p id="${id}-coverage-warning" class="map-warning" hidden></p>` +
      `<p id="${id}-tile-warning" class="map-warning" hidden></p>` +
      `<div id="${id}-canvas" class="map-canvas"></div>`;
    afterSection.after(section);

    // -------------------------------------------------------------- setup

    function loadLayerPrefs() {
      try {
        return JSON.parse(localStorage.getItem(storageKey)) || {};
      } catch {
        return {};
      }
    }

    function saveLayerPrefs() {
      const base = currentBaseName();
      const center = map.getCenter();
      const prefs = {
        base,
        hiking: Boolean(hikingLayer && map.hasLayer(hikingLayer)),
        icons: map.hasLayer(iconLayer),
        plain: map.hasLayer(plainLayer),
        // Where the map was left, used when it is opened without a file.
        view: { lat: center.lat, lng: center.lng, zoom: map.getZoom() },
      };
      try {
        localStorage.setItem(storageKey, JSON.stringify(prefs));
      } catch {
        // Storage can be unavailable (e.g. private mode); the choice is simply not remembered.
      }
    }

    const currentBaseName = () => Object.keys(tileLayers).find((name) => map.hasLayer(tileLayers[name]));

    function watchTiles(layer) {
      layer.on('tileload', () => {
        tileStats.loaded++;
        updateTileWarning();
      });
      layer.on('tileerror', () => {
        tileStats.failed++;
        updateTileWarning();
      });
    }

    function updateTileWarning() {
      const el = document.getElementById(`${id}-tile-warning`);
      const failing = tileStats.failed >= 4 && tileStats.failed > tileStats.loaded;
      el.hidden = !failing;
      if (failing) el.innerHTML = tileWarningHtml(currentBaseName());
    }

    /** Warns when the track is outside the area covered by the selected base map (offline maps only cover a region). */
    function updateCoverageWarning() {
      const el = document.getElementById(`${id}-coverage-warning`);
      const name = map && currentBaseName();
      const area = name && baseLayers[name].options.bounds;
      const outside = Boolean(area && dataBounds && !L.latLngBounds(area).intersects(dataBounds));
      el.hidden = !outside;
      if (outside) {
        el.textContent = `The track is outside the area covered by “${name}”, so no map is shown under it. Choose another map in the layer button, or extract tiles for this area.`;
      }
    }

    function ensureMap() {
      if (map) return;
      const prefs = loadLayerPrefs();
      map = L.map(`${id}-canvas`, { maxZoom: 19, zoomSnap: 0.5 });

      for (const [name, def] of Object.entries(baseLayers)) {
        tileLayers[name] = L.tileLayer(def.url, { ...def.options, maxZoom: 19 });
        watchTiles(tileLayers[name]);
      }
      if (hiking) hikingLayer = L.tileLayer(hiking.url, { ...hiking.options, maxZoom: 19 });
      trackLayer = L.layerGroup().addTo(map);
      iconLayer = L.layerGroup();
      plainLayer = L.layerGroup();

      const baseName = tileLayers[prefs.base] ? prefs.base : Object.keys(tileLayers)[0];
      tileLayers[baseName].addTo(map);
      if (hikingLayer && prefs.hiking) hikingLayer.addTo(map);
      if (prefs.icons !== false) iconLayer.addTo(map);
      if (prefs.plain) plainLayer.addTo(map);

      const overlays = {};
      if (hikingLayer) overlays[OVERLAY_NAMES.hiking] = hikingLayer;
      overlays[OVERLAY_NAMES.icons] = iconLayer;
      overlays[OVERLAY_NAMES.plain] = plainLayer;
      L.control.layers(tileLayers, overlays).addTo(map);
      L.control.scale({ imperial: false }).addTo(map);
      addZoomLevelControl(map);

      map.on('contextmenu', (e) => {
        L.popup({ className: 'coord-popup', maxWidth: 300 })
          .setLatLng(e.latlng)
          .setContent(coordPopupHtml(e.latlng, current && current.track))
          .openOn(map);
      });
      SvoPathEditor.attach({
        map,
        toolbar: document.getElementById(`${id}-path-toolbar`),
        status: document.getElementById(`${id}-path-status`),
        // Path ends snap to the icons of the opened file.
        snapTargets: () => [...markersByRow.values()].filter((m) => map.hasLayer(m)).map((m) => m.getLatLng()),
      });
      map.on('baselayerchange overlayadd overlayremove moveend', saveLayerPrefs);
      map.on('baselayerchange', () => {
        tileStats = { loaded: 0, failed: 0 };
        updateTileWarning();
        updateCoverageWarning();
      });
    }

    /** Without a file: where the map was left, else the area of the selected offline map, else the whole world. */
    function showStartView() {
      const saved = loadLayerPrefs().view;
      const area = baseLayers[currentBaseName()].options.bounds;
      if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng) && Number.isFinite(saved.zoom)) {
        map.setView([saved.lat, saved.lng], saved.zoom);
      } else if (area) {
        map.fitBounds(area);
      } else {
        map.setView([30, 10], 2);
      }
    }

    // -------------------------------------------------------------- drawing

    function drawTrack(track, helpers) {
      trackLayer.clearLayers();
      if (!track || track.coords.length < 2) return;

      const parts = [];
      let part = [];
      track.coords.forEach((c, i) => {
        if (track.partStarts.has(i) && part.length) {
          parts.push(part);
          part = [];
        }
        part.push([c.lat, c.lon]);
      });
      if (part.length) parts.push(part);

      for (const latlngs of parts) {
        L.polyline(latlngs, { color: '#0b6bcb', weight: 4, opacity: 0.9 }).addTo(trackLayer);
      }
      // Jumps between separately recorded segments: drawn dashed, not counted in the distance.
      parts.slice(1).forEach((p, i) => {
        const from = parts[i][parts[i].length - 1];
        const gap = track.gaps[i];
        L.polyline([from, p[0]], { color: '#6b7280', weight: 2, opacity: 0.8, dashArray: '6 6' })
          .bindTooltip(`Not recorded: jump of ${helpers.formatDistance(gap ? gap.jump : 0)} (not counted in the distance)`, { sticky: true })
          .addTo(trackLayer);
      });

      const first = track.coords[0];
      const last = track.coords[track.coords.length - 1];
      L.circleMarker([first.lat, first.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 })
        .bindTooltip('Start')
        .addTo(trackLayer);
      L.circleMarker([last.lat, last.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#dc2626', fillOpacity: 1 })
        .bindTooltip(`End – ${helpers.formatDistance(track.length)}`)
        .addTo(trackLayer);
    }

    function drawPoints(route, helpers) {
      iconLayer.clearLayers();
      plainLayer.clearLayers();
      markersByRow = new Map();
      shownSelection = null;

      route.rows.forEach((row, i) => {
        if (row.kind !== 'point') return;
        const marker = helpers.hasIcon(row)
          ? iconMarker(row, helpers).addTo(iconLayer)
          : L.circleMarker([row.lat, row.lon], { radius: 5, color: '#374151', weight: 1.5, fillColor: '#fff', fillOpacity: 1 })
            .bindTooltip(row.name)
            .addTo(plainLayer);
        marker.bindPopup(popupHtml(row, helpers), { maxWidth: 320 });
        marker.on('click', () => document.dispatchEvent(new CustomEvent('svomaps:select', { detail: { rowIndex: i } })));
        markersByRow.set(i, marker);
      });
    }

    function fitToData(route, track) {
      const latlngs = [];
      if (track) for (const c of track.coords) latlngs.push([c.lat, c.lon]);
      for (const r of route.rows) if (Number.isFinite(r.lat)) latlngs.push([r.lat, r.lon]);
      dataBounds = latlngs.length ? L.latLngBounds(latlngs) : null;
      if (dataBounds) map.fitBounds(dataBounds, { padding: [30, 30] });
      else showStartView();
      updateCoverageWarning();
    }

    function showSelection(selected) {
      if (shownSelection === selected) return;
      setMarkerSelected(markersByRow.get(shownSelection), false);
      shownSelection = selected;
      const marker = markersByRow.get(selected);
      if (!marker) return;
      setMarkerSelected(marker, true);
      const onMap = iconLayer.hasLayer(marker) ? map.hasLayer(iconLayer) : map.hasLayer(plainLayer);
      if (onMap && !marker.isPopupOpen()) marker.openPopup();
    }

    function render() {
      if (!current || current.view !== id) return;
      ensureMap();
      map.invalidateSize();
      if (!current.route) {
        // No file opened yet: just the map.
        if (!hasView) showStartView();
        hasView = true;
        return;
      }
      if (current.track !== drawnTrack) {
        drawTrack(current.track, current.helpers);
        drawnTrack = current.track;
      }
      if (current.route !== drawnRoute) {
        drawPoints(current.route, current.helpers);
        drawnRoute = current.route;
      }
      if (current.fileId !== fittedFileId) {
        fitToData(current.route, current.track);
        fittedFileId = current.fileId;
        hasView = true;
      }
      showSelection(current.selected);
    }

    const view = {
      tab,
      section,
      update(detail) {
        current = detail;
        render();
      },
    };
    views.push(view);
    if (lastUpdate) view.update(lastUpdate);
    document.dispatchEvent(new CustomEvent('svomaps:viewadded', { detail: { id } }));
    return view;
  }

  /** Whole numbers stay as "14"; half steps (zoomSnap is 0.5) stay as "14.5". */
  function formatMapZoom(zoom) {
    const rounded = Math.round(zoom * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function addZoomLevelControl(map) {
    const ZoomLevel = L.Control.extend({
      options: { position: 'topleft' },
      onAdd(m) {
        const el = L.DomUtil.create('div', 'leaflet-control map-zoom-level');
        el.setAttribute('aria-live', 'polite');
        const refresh = () => {
          const z = m.getZoom();
          el.textContent = Number.isFinite(z) ? `Zoom ${formatMapZoom(z)}` : 'Zoom';
        };
        m.on('zoom zoomend', refresh);
        refresh();
        return el;
      },
    });
    new ZoomLevel().addTo(map);
  }

  // ---------------------------------------------------------------- right-click coordinates

  const NEAR_TRACK_METERS = 200;

  /** Nearest track vertex to latlng, as { along, away } in metres, or null. */
  function nearestOnTrack(latlng, track) {
    if (!track || !track.coords.length) return null;
    let best = null;
    track.coords.forEach((c, i) => {
      const away = latlng.distanceTo([c.lat, c.lon]);
      if (!best || away < best.away) best = { along: track.cumulative[i], away };
    });
    return best;
  }

  function coordPopupHtml(latlng, track) {
    const lat = latlng.lat.toFixed(6);
    const lon = L.Util.wrapNum(latlng.lng, [-180, 180], true).toFixed(6);
    const near = nearestOnTrack(latlng, track);
    return '<div class="map-popup">' +
      '<h4>📍 Coordinates</h4>' +
      `<div>Latitude: <span class="coords">${lat}</span></div>` +
      `<div>Longitude: <span class="coords">${lon}</span></div>` +
      (near && near.away <= NEAR_TRACK_METERS
        ? `<div class="popup-track">On the track at <strong>${(near.along / 1000).toFixed(3)} km</strong> from the start (${Math.round(near.away)} m away)</div>`
        : '') +
      `<button type="button" class="btn coord-copy" data-copy="${lat}, ${lon}">Copy “${lat}, ${lon}”</button>` +
    '</div>';
  }

  /** navigator.clipboard needs a secure context, which a page opened from disk may not be. */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
  }

  document.addEventListener('click', (e) => {
    const button = e.target.closest('.coord-copy');
    if (!button) return;
    copyText(button.dataset.copy).then(
      () => { button.textContent = '✓ Copied'; },
      () => { button.textContent = 'Copy failed: select the numbers above'; },
    );
  });

  // ---------------------------------------------------------------- shared marker helpers

  function popupHtml(row, helpers) {
    const { escapeHtml, formatDistance, formatCoords, iconHtml } = helpers;
    return '<div class="map-popup">' +
      `<h4>${iconHtml(row, 20)}${escapeHtml(row.name)}</h4>` +
      `<div>Distance from start: <strong>${formatDistance(row.cumulative)}</strong></div>` +
      `<div>Coordinates: <span class="coords">${formatCoords(row)}</span></div>` +
      (row.alt != null ? `<div>Elevation: ${Math.round(row.alt)} m</div>` : '') +
      (row.description ? `<div class="popup-desc">${escapeHtml(row.description)}</div>` : '') +
      (row.comment ? `<div class="popup-comment">💬 ${escapeHtml(row.comment)}</div>` : '') +
    '</div>';
  }

  function iconMarker(row, helpers) {
    const hasImage = Boolean(row.icon);
    const html =
      `<div class="svo-pin ${hasImage ? 'has-img' : 'emoji-only'}">` +
        helpers.iconHtml(row, 28) +
        (row.comment ? '<span class="pin-comment">💬</span>' : '') +
      '</div>';
    const icon = L.divIcon({
      className: 'svo-map-icon',
      html,
      iconSize: [28, 28],
      // Image pins point at the location with their bottom centre (as the KML hotSpot does); emojis are centred.
      iconAnchor: hasImage ? [14, 28] : [14, 14],
      popupAnchor: [0, hasImage ? -26 : -12],
    });
    return L.marker([row.lat, row.lon], { icon, title: row.name, riseOnHover: true });
  }

  function setMarkerSelected(marker, selected) {
    if (!marker) return;
    const el = marker.getElement && marker.getElement();
    if (el) el.classList.toggle('selected', selected);
    if (marker.setZIndexOffset) marker.setZIndexOffset(selected ? 1000 : 0);
    if (marker.setStyle) marker.setStyle({ fillColor: selected ? '#0b6bcb' : '#fff' });
  }

  // ---------------------------------------------------------------- the two pages

  const onlineView = createMapView({
    id: 'map',
    label: 'Map',
    afterTab: document.querySelector('.tab[data-view="line"]'),
    afterSection: document.getElementById('view-line'),
    storageKey: 'svomaps.map.layers',
    baseLayers: ONLINE_BASE_LAYERS,
    hiking: HIKING_OVERLAY,
    hint: 'Use the layer button (top right of the map) to switch between the street map and satellite images, or to show marked hiking trails. Click an icon for its details.',
    infoHtml: OPENED_FROM_DISK
      ? 'The app was opened directly from disk, which the main OpenStreetMap server may block, so the map uses another street map server. ' +
        'If the tiles show “Access blocked” or “API key required”, pick another map in the layer button. ' +
        `For the standard OpenStreetMap server, ${SERVE_HINT}.`
      : '',
    tileWarningHtml: () => (OPENED_FROM_DISK
      ? 'Map tiles could not be loaded. Check the internet connection. Some tile servers refuse pages opened directly from disk: ' +
        `${SERVE_HINT}, or choose another map in the layer button.`
      : 'Map tiles could not be loaded. Check the internet connection, or choose another map in the layer button.'),
  });

  function offlineBaseLayers(tilesets) {
    const layers = {};
    for (const t of tilesets) {
      const zooms = t.minzoom === t.maxzoom ? `zoom ${t.minzoom}` : `zoom ${t.minzoom}–${t.maxzoom}`;
      let name = `${t.name} (${zooms})`;
      if (layers[name]) name = `${t.name} – ${t.folder} (${zooms})`;
      const options = {
        minNativeZoom: t.minzoom,
        maxNativeZoom: t.maxzoom,
        attribution: t.attribution || `Offline map: ${t.folder}`,
      };
      // MBTiles bounds are west,south,east,north; outside them no tiles are requested.
      if (t.bounds) options.bounds = [[t.bounds[1], t.bounds[0]], [t.bounds[3], t.bounds[2]]];
      layers[name] = { url: t.url, folder: t.folder, options };
    }
    return layers;
  }

  function createOfflineView(tilesets) {
    const baseLayers = offlineBaseLayers(tilesets);
    createMapView({
      id: 'offline',
      label: 'Offline',
      afterTab: onlineView.tab,
      afterSection: onlineView.section,
      storageKey: 'svomaps.offline.layers',
      baseLayers,
      hiking: null,
      hint: 'Map tiles stored on this PC in <code>map/tile</code>: no internet connection is needed. ' +
        'Use the layer button (top right of the map) to switch between the offline maps. Click an icon for its details.',
      infoHtml: '',
      tileWarningHtml: (name) =>
        `Some tiles are missing in <code>map/tile/${baseLayers[name] ? baseLayers[name].folder : ''}</code> for this area or zoom level. ` +
        'Zoom in or out, or extract an MBTiles file that covers this area with <code>python3 create-tiles.py file.mbtiles</code>.',
    });
  }

  /** map/tile/tiles.js is a script (not JSON) so it can also be read when the app is opened from disk. */
  function loadOfflineTilesets() {
    const script = document.createElement('script');
    script.src = OFFLINE_INDEX + (OPENED_FROM_DISK ? '' : '?t=' + Date.now());
    script.onload = () => {
      const tilesets = (window.SVOMAPS_OFFLINE_TILESETS || []).filter((t) => t && t.url && Number.isFinite(t.minzoom) && Number.isFinite(t.maxzoom));
      if (tilesets.length) createOfflineView(tilesets);
    };
    script.onerror = () => script.remove();
    document.head.appendChild(script);
  }

  document.addEventListener('svomaps:update', (e) => {
    lastUpdate = e.detail;
    for (const v of views) v.update(e.detail);
  });

  loadOfflineTilesets();
})();
