// Path drawing on the map pages. In "Draw path" mode the user left-clicks a point and drags to another one;
// on release the route between them along footpaths / bike paths / roads is drawn (FOSSGIS OSRM servers,
// needs internet, otherwise the segment stays a straight line). Segments can be repeated to build a longer
// path. "Create Path" saves it as a KMZ file in the project's "path" folder:
//   - through map/server.py (started by map/serve.sh or map\serve.bat) when the app runs on http://localhost,
//   - else in the folder chosen once with the browser's folder picker (Chrome / Edge),
//   - else as a normal download.
// The drawn path is shared by the Map and Offline pages.
(function (global) {
  'use strict';

  const ROUTERS = {
    foot: { label: 'footpaths (walking)', url: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/' },
    bike: { label: 'bike paths', url: 'https://routing.openstreetmap.de/routed-bike/route/v1/bike/' },
    car: { label: 'roads (car)', url: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/' },
    straight: { label: 'straight line', url: null },
  };
  const ROUTE_ATTRIBUTION = 'Routes: <a href="https://routing.openstreetmap.de">FOSSGIS OSRM</a>';
  const PROFILE_KEY = 'svomaps.path.profile';
  const SNAP_PX = 15;
  const MIN_DRAG_PX = 6;
  const ROUTE_TIMEOUT_MS = 15000;
  const PATH_COLOR = '#ea580c';
  // KML colours are aabbggrr.
  const KML_PATH_COLOR = 'ff0c58ea';

  /** { from: L.LatLng, to: L.LatLng, coords: [[lat, lon]], profile, status: 'loading' | 'routed' | 'straight' | 'failed' } */
  const segments = [];
  const editors = [];
  let drawing = false;
  let profile = loadProfile();
  let folderHandle = null;

  function loadProfile() {
    try {
      const saved = localStorage.getItem(PROFILE_KEY);
      return ROUTERS[saved] ? saved : 'foot';
    } catch {
      return 'foot';
    }
  }

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escapeXml = escapeHtml;
  const formatKm = (m) => `${(m / 1000).toFixed(3)} km`;
  const pad = (n) => String(n).padStart(2, '0');

  function defaultName() {
    const d = new Date();
    return `path_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  }

  /** A safe file name ending in .kmz. */
  function fileNameFrom(input) {
    const base = (input || '').trim().replace(/\.kmz$/i, '').replace(/[^\w\-. ]+/g, '_').replace(/^[.\s]+/, '').slice(0, 80);
    return (base || defaultName()) + '.kmz';
  }

  const lineLength = (coords) => coords.reduce((sum, c, i) => (i ? sum + L.latLng(coords[i - 1]).distanceTo(c) : 0), 0);
  const totalLength = () => segments.reduce((sum, s) => sum + lineLength(s.coords), 0);

  // ---------------------------------------------------------------- toolbar

  function toolbarHtml() {
    const options = Object.entries(ROUTERS)
      .map(([key, r]) => `<option value="${key}"${key === profile ? ' selected' : ''}>${r.label}</option>`)
      .join('');
    return '<button type="button" class="btn path-draw" aria-pressed="false" title="Left-click a point on the map and drag to another one">✏️ Draw path</button>' +
      `<label>Follow <select class="path-profile">${options}</select></label>` +
      '<button type="button" class="btn path-undo" title="Remove the last segment">↶ Undo</button>' +
      '<button type="button" class="btn path-clear" title="Remove the whole path">Clear</button>' +
      '<span class="path-info"></span>' +
      '<label class="path-name-label">Name <input class="path-name" type="text" maxlength="80" spellcheck="false"></label>' +
      '<button type="button" class="btn btn-primary path-create" title="Save the path as a KMZ file in the project folder &quot;path&quot;">Create Path</button>';
  }

  function attach({ map, toolbar, status, snapTargets }) {
    toolbar.innerHTML = toolbarHtml();
    toolbar.querySelector('.path-name').placeholder = defaultName();
    const editor = { map, toolbar, status, snapTargets, layer: L.layerGroup().addTo(map), drag: null, justDrew: false };
    editors.push(editor);

    toolbar.querySelector('.path-draw').addEventListener('click', () => {
      drawing = !drawing;
      refresh();
    });
    toolbar.querySelector('.path-profile').addEventListener('change', (e) => {
      profile = e.target.value;
      for (const ed of editors) ed.toolbar.querySelector('.path-profile').value = profile;
      try {
        localStorage.setItem(PROFILE_KEY, profile);
      } catch {
        // Not remembered.
      }
    });
    toolbar.querySelector('.path-undo').addEventListener('click', () => {
      segments.pop();
      refresh();
    });
    toolbar.querySelector('.path-clear').addEventListener('click', () => {
      if (segments.length > 1 && !confirm(`Remove the whole path (${segments.length} segments)?`)) return;
      segments.length = 0;
      refresh();
    });
    toolbar.querySelector('.path-create').addEventListener('click', () => createPath(editor));

    const container = map.getContainer();
    container.addEventListener('mousedown', (e) => startDrag(editor, e), true);
    // While drawing, clicks must not open the popups of the icons under the mouse.
    container.addEventListener('click', (e) => {
      if (drawing && !e.target.closest('.leaflet-control, .leaflet-popup')) e.stopPropagation();
    }, true);
    map.attributionControl.addAttribution(ROUTE_ATTRIBUTION);
    refresh();
  }

  // ---------------------------------------------------------------- drawing

  /** The point under the mouse, snapped to a segment end or a KML point when close enough. */
  function snapped(editor, e) {
    const { map } = editor;
    const latlng = map.mouseEventToLatLng(e);
    const here = map.latLngToContainerPoint(latlng);
    const candidates = [];
    for (let i = segments.length - 1; i >= 0; i--) candidates.push(segments[i].to, segments[i].from);
    candidates.push(...editor.snapTargets());
    let best = null;
    let bestPx = SNAP_PX;
    for (const c of candidates) {
      const px = map.latLngToContainerPoint(c).distanceTo(here);
      if (px <= bestPx) {
        best = c;
        bestPx = px;
      }
    }
    return L.latLng(best || latlng);
  }

  function startDrag(editor, e) {
    if (!drawing || e.button !== 0 || e.target.closest('.leaflet-control, .leaflet-popup')) return;
    e.preventDefault();
    e.stopPropagation();
    const start = snapped(editor, e);
    editor.drag = {
      start,
      startPx: L.point(e.clientX, e.clientY),
      line: L.polyline([start, start], { color: PATH_COLOR, weight: 3, dashArray: '6 6', interactive: false }).addTo(editor.layer),
    };
  }

  document.addEventListener('mousemove', (e) => {
    for (const ed of editors) {
      if (ed.drag) ed.drag.line.setLatLngs([ed.drag.start, snapped(ed, e)]);
    }
  });

  document.addEventListener('mouseup', (e) => {
    for (const ed of editors) {
      if (!ed.drag) continue;
      const { start, startPx, line } = ed.drag;
      ed.drag = null;
      ed.layer.removeLayer(line);
      if (startPx.distanceTo(L.point(e.clientX, e.clientY)) < MIN_DRAG_PX) continue;
      const end = snapped(ed, e);
      if (start.equals(end)) continue;
      addSegment(start, end);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const ed of editors) {
      if (!ed.drag) continue;
      ed.layer.removeLayer(ed.drag.line);
      ed.drag = null;
    }
  });

  function addSegment(from, to) {
    const routed = Boolean(ROUTERS[profile].url);
    const segment = { from, to, coords: [[from.lat, from.lng], [to.lat, to.lng]], profile, status: routed ? 'loading' : 'straight' };
    segments.push(segment);
    refresh();
    if (routed) route(segment);
  }

  async function route(segment) {
    const { from, to } = segment;
    const url = `${ROUTERS[segment.profile].url}${from.lng.toFixed(6)},${from.lat.toFixed(6)};${to.lng.toFixed(6)},${to.lat.toFixed(6)}?overview=full&geometries=geojson`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS);
    try {
      const response = await fetch(url, { signal: controller.signal });
      const data = await response.json();
      const geometry = data.code === 'Ok' && data.routes && data.routes[0] && data.routes[0].geometry;
      if (!geometry || geometry.coordinates.length < 2) throw new Error(data.message || data.code || 'no route');
      const coords = geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      // The route starts and ends on the nearest road: join it to the points the user chose.
      if (from.distanceTo(coords[0]) > 1) coords.unshift([from.lat, from.lng]);
      if (to.distanceTo(coords[coords.length - 1]) > 1) coords.push([to.lat, to.lng]);
      segment.coords = coords;
      segment.status = 'routed';
    } catch {
      segment.status = 'failed';
    } finally {
      clearTimeout(timer);
    }
    if (segments.includes(segment)) refresh();
  }

  // ---------------------------------------------------------------- display

  function refresh() {
    const loading = segments.filter((s) => s.status === 'loading').length;
    const failed = segments.filter((s) => s.status === 'failed').length;
    let info = segments.length
      ? `${segments.length} segment${segments.length === 1 ? '' : 's'} · ${formatKm(totalLength())}`
      : (drawing ? 'Left-click a point and drag to another one, then release.' : '');
    if (loading) info += ` · finding the route…`;
    if (failed) info += ` · ${failed} drawn as a straight line (no route found or no internet)`;

    for (const ed of editors) {
      const { map, toolbar, layer } = ed;
      toolbar.querySelector('.path-draw').setAttribute('aria-pressed', String(drawing));
      toolbar.querySelector('.path-undo').disabled = !segments.length;
      toolbar.querySelector('.path-clear').disabled = !segments.length;
      toolbar.querySelector('.path-create').disabled = !segments.length || loading > 0;
      toolbar.querySelector('.path-info').textContent = info;
      map.getContainer().classList.toggle('path-drawing', drawing);
      if (drawing) {
        map.dragging.disable();
        map.doubleClickZoom.disable();
      } else {
        map.dragging.enable();
        map.doubleClickZoom.enable();
      }

      layer.eachLayer((l) => {
        if (!ed.drag || l !== ed.drag.line) layer.removeLayer(l);
      });
      segments.forEach((s, i) => {
        const style = s.status === 'routed' || s.status === 'straight'
          ? { color: PATH_COLOR, weight: 5, opacity: 0.9 }
          : { color: PATH_COLOR, weight: 3, opacity: 0.8, dashArray: '6 6' };
        L.polyline(s.coords, { ...style, interactive: !drawing })
          .bindTooltip(`Segment ${i + 1}: ${formatKm(lineLength(s.coords))} · ${s.status === 'failed' ? 'straight line (no route found)' : ROUTERS[s.profile].label}`, { sticky: true })
          .addTo(layer);
      });
      for (const p of pathPoints()) {
        L.circleMarker(p, { radius: 5, color: '#fff', weight: 2, fillColor: PATH_COLOR, fillOpacity: 1, interactive: false }).addTo(layer);
      }
    }
  }

  /** The segment ends, without repeating the joints between connected segments. */
  function pathPoints() {
    const points = [];
    for (const s of segments) {
      if (!points.length || !points[points.length - 1].equals(s.from)) points.push(s.from);
      points.push(s.to);
    }
    return points;
  }

  function showStatus(editor, html, isError) {
    for (const ed of editors) ed.status.hidden = true;
    editor.status.innerHTML = html;
    editor.status.classList.toggle('error', Boolean(isError));
    editor.status.hidden = false;
  }

  // ---------------------------------------------------------------- KMZ file

  /** Connected segments form one line; a jump between segments starts a new line. */
  function pathLines() {
    const lines = [];
    let line = null;
    for (const s of segments) {
      if (line && line.end.equals(s.from)) {
        line.coords.push(...s.coords.slice(1));
      } else {
        line = { coords: s.coords.slice() };
        lines.push(line);
      }
      line.end = s.to;
    }
    return lines.map((l) => l.coords);
  }

  // No altitude: the routers do not give one, and 0 would show up as a wrong elevation.
  const kmlCoords = (coords) => coords.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(' ');

  function buildKml(title) {
    const lines = pathLines();
    const total = totalLength();
    const lineXml = (coords) => `<LineString><tessellate>1</tessellate><coordinates>${kmlCoords(coords)}</coordinates></LineString>`;
    const geometry = lines.length === 1 ? lineXml(lines[0]) : `<MultiGeometry>${lines.map(lineXml).join('')}</MultiGeometry>`;

    // Distance of each segment end from the start, along the drawn path.
    let along = 0;
    const marks = [];
    segments.forEach((s, i) => {
      if (i === 0 || !segments[i - 1].to.equals(s.from)) marks.push({ at: s.from, along });
      along += lineLength(s.coords);
      marks.push({ at: s.to, along });
    });
    const points = marks.map((m, i) => {
      const label = i === 0 ? 'Start' : i === marks.length - 1 ? 'End' : `Point ${i + 1}`;
      return '  <Placemark>\n' +
        `    <name>${label}</name>\n` +
        `    <description>${escapeXml(`${formatKm(m.along)} from the start`)}</description>\n` +
        '    <ExtendedData><Data name="emoji"><value>📍</value></Data></ExtendedData>\n' +
        `    <Point><coordinates>${kmlCoords([[m.at.lat, m.at.lng]])}</coordinates></Point>\n` +
        '  </Placemark>\n';
    }).join('');

    const routedWith = [...new Set(segments.map((s) => (s.status === 'failed' ? 'straight line' : ROUTERS[s.profile].label)))].join(', ');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<kml xmlns="http://www.opengis.net/kml/2.2">\n' +
      '<Document>\n' +
      `  <name>${escapeXml(title)}</name>\n` +
      `  <description>${escapeXml(`Path created with SVO Maps on ${new Date().toLocaleString()}: ${formatKm(total)}, ${segments.length} segments (${routedWith}). Routes from routing.openstreetmap.de, map data © OpenStreetMap contributors.`)}</description>\n` +
      `  <Style id="svomaps-path"><LineStyle><color>${KML_PATH_COLOR}</color><width>4</width></LineStyle></Style>\n` +
      '  <Placemark>\n' +
      `    <name>${escapeXml(title)}</name>\n` +
      `    <description>${escapeXml(formatKm(total))}</description>\n` +
      '    <styleUrl>#svomaps-path</styleUrl>\n' +
      `    ${geometry}\n` +
      '  </Placemark>\n' +
      points +
      '</Document>\n' +
      '</kml>\n';
  }

  // ---------------------------------------------------------------- saving

  async function createPath(editor) {
    const input = editor.toolbar.querySelector('.path-name');
    const fileName = fileNameFrom(input.value);
    const title = fileName.replace(/\.kmz$/, '');
    const kml = buildKml(title);
    const blob = await KmzReader.writeZip(new Map([['doc.kml', new TextEncoder().encode(kml)]]));

    try {
      const saved = await saveViaServer(fileName, blob);
      if (!saved) {
        const inFolder = await saveViaFolderPicker(editor, fileName, blob);
        if (!inFolder) {
          download(fileName, blob);
          showStatus(editor, `<strong>${escapeHtml(fileName)}</strong> was downloaded: this browser cannot write into the project folder. ` +
            'Move it into the <code>path</code> folder, or start <code>map\\serve.bat</code> (Windows) / <code>map/serve.sh</code> and open <code>http://localhost:8000</code> to save there directly.');
          return;
        }
        showStatus(editor, `Saved <strong>${escapeHtml(inFolder)}</strong>.`);
      } else {
        showStatus(editor, `Saved <strong>${escapeHtml(saved)}</strong> in the project folder.`);
      }
      input.value = '';
      input.placeholder = defaultName();
    } catch (err) {
      if (err && err.name === 'AbortError') {
        showStatus(editor, 'Not saved: no folder was chosen.', true);
        return;
      }
      showStatus(editor, `The path could not be saved: ${escapeHtml(err && err.message ? err.message : String(err))}`, true);
    }
  }

  /** map/server.py writes the file into <project>/path. Returns the saved path, or null without that server. */
  async function saveViaServer(fileName, blob) {
    if (!/^https?:$/.test(location.protocol)) return null;
    let response;
    try {
      response = await fetch(`api/save-path?name=${encodeURIComponent(fileName)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.google-earth.kmz' },
        body: blob,
      });
    } catch {
      return null;
    }
    // python -m http.server answers 501 to POST requests: the app is served without map/server.py.
    if (response.status === 404 || response.status === 405 || response.status === 501) return null;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `server error ${response.status}`);
    return result.path;
  }

  /** Chrome / Edge: the user chooses the project folder once; the file goes into its "path" subfolder. */
  async function saveViaFolderPicker(editor, fileName, blob) {
    if (typeof global.showDirectoryPicker !== 'function') return null;
    if (!folderHandle) {
      showStatus(editor, 'Choose the project folder (the one with <code>index.html</code>): the path is saved in its <code>path</code> subfolder.');
      const chosen = await global.showDirectoryPicker({ id: 'svomaps-project', mode: 'readwrite' });
      folderHandle = chosen.name === 'path' ? chosen : await chosen.getDirectoryHandle('path', { create: true });
    }
    const name = await uniqueName(folderHandle, fileName);
    const file = await folderHandle.getFileHandle(name, { create: true });
    const writable = await file.createWritable();
    await writable.write(blob);
    await writable.close();
    return `path/${name}`;
  }

  async function uniqueName(folder, fileName) {
    const base = fileName.replace(/\.kmz$/, '');
    for (let i = 1; ; i++) {
      const name = i === 1 ? fileName : `${base}_${i}.kmz`;
      try {
        await folder.getFileHandle(name);
      } catch {
        return name;
      }
    }
  }

  function download(fileName, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  global.SvoPathEditor = { attach };
})(window);
