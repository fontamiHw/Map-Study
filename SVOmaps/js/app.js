(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  // overrides: original point index -> { icon, emoji } replacing the icon from the file.
  // comments: original point index -> comment text replacing the comment from the file.
  // pinned: the selected point was clicked, so hovering other points does not replace it.
  // added: points added by the user in this session; deleted: indexes of user-added points from the file that were deleted.
  const state = {
    parsed: null, route: null, fileName: '', blobUrls: [], view: 'table', zoom: 1,
    selected: null, pinned: false, overrides: new Map(), comments: new Map(),
    added: [], deleted: new Set(), nextAddedIndex: 0,
  };

  // Icon of the points added by the user.
  const ADDED_EMOJI = '📌';

  const EXTRA_EMOJIS = ['📍', '⭐', '🚩', '⚠️', '⛰️', '🏠', '⛺', '💧', '🍴', '☕', '📷', '🅿️', '🚻', '🚌', 'ℹ️'];

  // ---------------------------------------------------------------- formatting

  const escapeHtml = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function formatDistance(m) {
    if (!Number.isFinite(m)) return '';
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
  }

  /** Kilometers with 3 decimals (meter precision), as used to add points at a distance. */
  const formatKm = (m) => (Number.isFinite(m) ? `${(m / 1000).toFixed(3)} km` : '');

  /** "lat, lon" in decimal degrees (6 decimals ≈ 0.1 m). */
  const formatCoords = (r) => (Number.isFinite(r.lat) && Number.isFinite(r.lon) ? `${r.lat.toFixed(6)}, ${r.lon.toFixed(6)}` : '');

  const hasIcon = (row) => Boolean(row.icon || row.emoji);

  // ---------------------------------------------------------------- icons

  /** Returns the id of an SVG filter that tints an icon like KML's IconStyle color does. */
  function tintFilterId(color) {
    if (!color) return null;
    const id = 'kml-tint-' + [color.r, color.g, color.b, color.a].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    if (!document.getElementById(id)) {
      const defs = $('#icon-filters defs');
      const ns = 'http://www.w3.org/2000/svg';
      const filter = document.createElementNS(ns, 'filter');
      filter.setAttribute('id', id);
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      const matrix = document.createElementNS(ns, 'feColorMatrix');
      matrix.setAttribute('type', 'matrix');
      matrix.setAttribute('values', `${color.r} 0 0 0 0  0 ${color.g} 0 0 0  0 0 ${color.b} 0 0  0 0 0 ${color.a} 0`);
      filter.appendChild(matrix);
      defs.appendChild(filter);
    }
    return id;
  }

  /** SVG <image> markup for a KML icon, usable inside any SVG. */
  function svgIconImage(icon, x, y, size) {
    const filterId = tintFilterId(icon.color);
    return `<image href="${escapeHtml(icon.src)}" x="${x}" y="${y}" width="${size}" height="${size}"` +
      (filterId ? ` filter="url(#${filterId})"` : '') + ' preserveAspectRatio="xMidYMid meet"/>';
  }

  function iconHtml(row, size = 26) {
    if (!hasIcon(row)) return '';
    const img = row.icon ? `<svg width="${size}" height="${size}">${svgIconImage(row.icon, 0, 0, size)}</svg>` : '';
    const emoji = row.emoji ? `<span class="emoji">${escapeHtml(row.emoji)}</span>` : '';
    return `<span class="icon">${img}${emoji}</span>`;
  }

  // ---------------------------------------------------------------- loading

  function isAbsoluteUrl(href) {
    return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
  }

  function normalizePath(path) {
    const out = [];
    for (const part of path.split('/')) {
      if (part === '..') out.pop();
      else if (part && part !== '.') out.push(part);
    }
    return out.join('/');
  }

  const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp' };

  async function loadFile(file) {
    const isKmz = /\.kmz$/i.test(file.name);
    let kmlText;
    let resolveHref = (href) => href;
    let entries = null;
    let docPath = null;

    if (isKmz) {
      entries = await KmzReader.readZip(await file.arrayBuffer());
      const kmlPaths = [...entries.keys()].filter((p) => /\.kml$/i.test(p));
      docPath = kmlPaths.find((p) => p.toLowerCase() === 'doc.kml') || kmlPaths.find((p) => !p.includes('/')) || kmlPaths[0];
      if (!docPath) throw new Error('The KMZ archive does not contain any .kml file.');
      kmlText = new TextDecoder('utf-8').decode(entries.get(docPath));
      const baseDir = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/') + 1) : '';
      const cache = new Map();
      resolveHref = (href) => {
        if (isAbsoluteUrl(href)) return href;
        const path = normalizePath(baseDir + decodeURIComponent(href));
        if (!entries.has(path)) return href;
        if (!cache.has(path)) {
          const ext = path.split('.').pop().toLowerCase();
          const url = URL.createObjectURL(new Blob([entries.get(path)], { type: MIME_BY_EXT[ext] || 'application/octet-stream' }));
          state.blobUrls.push(url);
          cache.set(path, url);
        }
        return cache.get(path);
      };
    } else {
      kmlText = await file.text();
    }

    const parsed = KmlTools.parseKml(kmlText, resolveHref);
    if (!parsed.points.length && parsed.track.coords.length < 2) throw new Error('No points or tracks were found in this file.');
    return { parsed, source: { isKmz, kmlText, entries, docPath } };
  }

  /** map/server.py copies the opened KMZ into <project>/upload. Does nothing without that server. */
  async function copyToUploadFolder(file) {
    if (!/^https?:$/.test(location.protocol)) return;
    try {
      const response = await fetch(`api/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.google-earth.kmz' },
        body: file,
      });
      // 404 / 405 / 501: the app is served without map/server.py, nothing to copy to.
      if ([404, 405, 501].includes(response.status)) return;
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `server error ${response.status}`);
      console.info(`KMZ copied to ${result.path}`);
    } catch (err) {
      console.warn('The KMZ could not be copied to the upload folder:', err);
    }
  }

  async function handleFile(file) {
    if (!file) return;
    showError('');
    const previousUrls = state.blobUrls;
    state.blobUrls = [];
    try {
      const loaded = await loadFile(file);
      state.parsed = loaded.parsed;
      state.source = loaded.source;
      state.fileName = file.name;
      state.fileId = (state.fileId || 0) + 1;
      $('#save-as').disabled = false;
      previousUrls.forEach((u) => URL.revokeObjectURL(u));
      state.selected = null;
      state.pinned = false;
      state.overrides = new Map();
      state.comments = new Map();
      state.added = [];
      state.deleted = new Set();
      state.nextAddedIndex = 0;
      state.discardDraft = true;
      closePicker();
      recompute();
      setView(viewFromHash());
      if (/\.kmz$/i.test(file.name)) copyToUploadFolder(file);
    } catch (err) {
      console.error(err);
      state.blobUrls.forEach((u) => URL.revokeObjectURL(u));
      state.blobUrls = previousUrls;
      showError(err.message || String(err));
    }
  }

  function showError(message) {
    const el = $('#error');
    el.textContent = message;
    el.hidden = !message;
  }

  // ---------------------------------------------------------------- views

  function currentMode() {
    return document.querySelector('input[name="mode"]:checked').value;
  }

  function effectiveParsed() {
    const points = state.parsed.points.filter((p) => !state.deleted.has(p.index)).map((p) => {
      let point = p;
      if (state.overrides.has(p.index)) point = { ...point, ...state.overrides.get(p.index), edited: true };
      if (state.comments.has(p.index)) point = { ...point, comment: state.comments.get(p.index), commentEdited: true };
      return point;
    });
    return { ...state.parsed, points: [...points, ...state.added] };
  }

  const sessionAdded = (index) => state.added.find((a) => a.index === index) || null;

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  /** e.g. "2 icon changes, 1 comment change", or '' when nothing was changed. */
  function changesSummary() {
    const parts = [];
    if (state.added.length) parts.push(plural(state.added.length, 'added point'));
    if (state.deleted.size) parts.push(plural(state.deleted.size, 'deleted point'));
    if (state.overrides.size) parts.push(plural(state.overrides.size, 'icon change'));
    if (state.comments.size) parts.push(plural(state.comments.size, 'comment change'));
    return parts.join(', ');
  }

  /** Stable identity of a row, independent of its position (which changes when points are added). */
  const rowKey = (r) => (r ? (r.kind === 'point' ? 'p' + r.index : r.kind) : null);
  const selectedKey = () => (state.route && state.selected != null ? rowKey(state.route.rows[state.selected]) : null);

  function recompute() {
    if (!state.parsed) return;
    const keepSelected = selectedKey();
    state.route = KmlTools.computeRoute(effectiveParsed(), currentMode());
    if (keepSelected) {
      const i = state.route.rows.findIndex((r) => rowKey(r) === keepSelected);
      state.selected = i >= 0 ? i : null;
      if (i < 0) state.pinned = false;
    }
    $('.mode').classList.toggle('disabled', !state.route.hasTrack);
    if (!state.route.hasTrack) document.querySelector('input[name="mode"][value="straight"]').checked = true;
    renderSummary();
    renderTable();
    renderLine();
    notifyViews();
  }

  /** Sends the current data to views living in other modules (e.g. map/js/map-view.js). */
  function notifyViews() {
    document.dispatchEvent(new CustomEvent('svomaps:update', {
      detail: {
        route: state.route,
        track: state.route && state.route.hasTrack ? state.parsed.track : null,
        fileId: state.fileId,
        selected: state.selected,
        view: state.view,
        helpers: { escapeHtml, formatDistance, formatCoords, iconHtml, hasIcon },
      },
    }));
  }

  const viewFromHash = () => {
    const view = location.hash.slice(1);
    return view && document.getElementById('view-' + view) ? view : 'table';
  };

  /** Views marked data-standalone (the map pages) can be shown before a file is opened. */
  const isStandalone = (view) => {
    const section = document.getElementById('view-' + view);
    return Boolean(section && section.hasAttribute('data-standalone'));
  };

  function setView(view) {
    if (state.view === 'line' && view !== 'line') commitPendingComment();
    const loaded = Boolean(state.route);
    const shown = loaded || isStandalone(view);
    state.view = view;
    if (shown && location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    document.querySelectorAll('.tab').forEach((b) => {
      b.disabled = !loaded && !isStandalone(b.dataset.view);
      b.setAttribute('aria-pressed', String(shown && b.dataset.view === view));
    });
    $('#drop-zone').classList.toggle('compact', shown);
    $('#summary').hidden = !loaded;
    document.querySelectorAll('main > section.view').forEach((s) => {
      s.hidden = !shown || s.id !== 'view-' + view;
    });
    if (loaded && view === 'line') renderLine();
    notifyViews();
  }

  function renderSummary() {
    const { route, parsed } = state;
    const pointRows = route.rows.filter((r) => r.kind === 'point');
    const cards = [
      ['File', escapeHtml(state.fileName)],
      ['Total distance', formatDistance(route.total)],
      ['Points', String(pointRows.length)],
      ['Points with icon', String(pointRows.filter(hasIcon).length)],
    ];
    if (route.hasTrack && route.mode === 'straight') cards.splice(2, 0, ['Track length', formatDistance(route.trackLength)]);
    if (route.gaps.length) {
      const jumps = route.gaps.reduce((s, g) => s + g.jump, 0);
      cards.push(['Track segments', `${route.gaps.length + 1} <small title="Jumps between separately recorded segments are not counted in the along-track distance">(${formatDistance(jumps)} of jumps not counted)</small>`]);
    }
    if (parsed.name) cards.splice(1, 0, ['Name', escapeHtml(parsed.name)]);
    $('#summary').innerHTML = cards.map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${v}</div></div>`).join('');
  }

  function renderTable() {
    const { rows, total, mode } = state.route;
    const showIcon = rows.some((r) => r.kind === 'point');
    const showDesc = rows.some((r) => r.description || r.comment);
    const showAlt = rows.some((r) => r.alt != null);
    const legLabel = mode === 'track' ? 'Distance from previous (along track)' : 'Distance from previous (straight line)';

    const head = ['<th class="num">#</th>'];
    if (showIcon) head.push('<th>Icon</th>');
    head.push('<th>Name</th>');
    if (showDesc) head.push('<th>Description</th>');
    head.push('<th>Coordinates (lat, lon)</th>');
    if (showAlt) head.push('<th class="num">Elevation</th>');
    head.push(`<th class="num">${legLabel}</th>`, '<th class="num">Distance from start</th>');

    let n = 0;
    const body = rows.map((r, i) => {
      const cells = [`<td class="num">${r.kind === 'point' ? ++n : ''}</td>`];
      if (showIcon) {
        let edit = '';
        if (r.kind === 'point' && r.userAdded) {
          edit = `<button type="button" class="icon-edit remove" data-action="delete" data-point="${r.index}" title="Delete this added point" aria-label="Delete this added point">🗑 Delete</button>`;
        } else if (r.kind === 'point') {
          edit = hasIcon(r)
            ? `<button type="button" class="icon-edit remove" data-action="remove" data-point="${r.index}" title="Remove icon" aria-label="Remove icon">✕</button>`
            : `<button type="button" class="icon-edit" data-action="add" data-point="${r.index}" title="Add icon">+ Add</button>`;
        }
        cells.push(`<td class="icon-cell">${iconHtml(r)}${edit}</td>`);
      }
      const warn = r.offTrack > 200 ? `<span class="warn">⚠ ${formatDistance(r.offTrack)} away from the track</span>` : '';
      const addedTag = r.userAdded ? `<span class="added-tag" title="Point added by you">${ADDED_EMOJI} added by you</span>` : '';
      cells.push(`<td>${escapeHtml(r.name)}${addedTag}${warn}</td>`);
      if (showDesc) {
        const comment = r.comment ? `<div class="comment" title="Comment (edit it on the distance line)">💬 ${escapeHtml(r.comment)}</div>` : '';
        cells.push(`<td class="desc">${escapeHtml(r.description)}${comment}</td>`);
      }
      cells.push(`<td class="coords">${formatCoords(r)}</td>`);
      if (showAlt) cells.push(`<td class="num">${r.alt != null ? Math.round(r.alt) + ' m' : ''}</td>`);
      cells.push(`<td class="num">${i === 0 ? '–' : formatDistance(r.leg)}</td>`, `<td class="num">${formatKm(r.cumulative)}</td>`);
      const rowClass = r.kind !== 'point' ? 'endpoint' : [r.edited ? 'edited' : '', r.userAdded ? 'user-added' : ''].join(' ').trim();
      return `<tr class="${rowClass}" data-key="${rowKey(r)}">${cells.join('')}</tr>`;
    });

    const summary = changesSummary();
    $('#edit-status').textContent = summary;
    $('#reset-icons').hidden = !summary;

    const colspan = head.length - 2;
    $('#points-table').innerHTML =
      `<thead><tr>${head.join('')}</tr></thead>` +
      `<tbody>${body.join('')}</tbody>` +
      `<tfoot><tr><td colspan="${colspan}">Total distance</td><td class="num">${formatDistance(total)}</td><td class="num"></td></tr></tfoot>`;
    updateAddForm();
  }

  // ---------------------------------------------------------------- adding points at a distance

  function updateAddForm() {
    const form = $('#add-point-form');
    const hasTrack = state.route && state.route.hasTrack;
    form.querySelectorAll('input, button').forEach((el) => (el.disabled = !hasTrack));
    form.classList.toggle('disabled', !hasTrack);
    if (!hasTrack) {
      $('#add-preview').textContent = 'Adding points needs a track (LineString) in the file.';
      return;
    }
    const maxKm = Math.floor(state.parsed.track.length) / 1000;
    $('#add-km').max = maxKm.toFixed(3);
    $('#add-km').placeholder = `0.000 – ${maxKm.toFixed(3)}`;
    updateAddPreview();
  }

  /** Reads the distance field: meters (integer) or an error message. */
  function readAddDistance() {
    const input = $('#add-km');
    const raw = input.value.trim().replace(',', '.');
    if (!raw) return { error: '' };
    if (!/^\d+(\.\d{1,3})?$/.test(raw)) return { error: 'Use km with up to 3 decimals, e.g. 12.345' };
    const meters = Math.round(Number(raw) * 1000);
    const max = Math.floor(state.parsed.track.length);
    if (meters > max) return { error: `The track is ${formatKm(max)} long` };
    return { meters };
  }

  function updateAddPreview() {
    const el = $('#add-preview');
    const { meters, error } = readAddDistance();
    el.classList.toggle('error', Boolean(error));
    if (meters == null) {
      el.textContent = error || 'Enter the distance from the start, measured along the track.';
      $('#add-name').placeholder = 'Name (optional)';
      return;
    }
    const pos = KmlTools.pointAtDistance(state.parsed.track, meters);
    el.textContent = `→ ${formatCoords(pos)}` + (pos.alt != null ? ` · ${Math.round(pos.alt)} m` : '');
    $('#add-name').placeholder = defaultAddedName(meters);
  }

  const defaultAddedName = (meters) => `Point at ${formatKm(meters)}`;

  function addPointFromForm(e) {
    e.preventDefault();
    const { meters, error } = readAddDistance();
    if (meters == null) {
      $('#add-preview').textContent = error || 'Please enter a distance.';
      $('#add-preview').classList.add('error');
      $('#add-km').focus();
      return;
    }
    const pos = KmlTools.pointAtDistance(state.parsed.track, meters);
    const index = state.parsed.points.length + state.nextAddedIndex++;
    state.added.push({
      index,
      placemark: null,
      name: $('#add-name').value.trim() || defaultAddedName(meters),
      description: `Added at ${formatKm(meters)} from the start`,
      comment: $('#add-comment').value.trim(),
      emoji: ADDED_EMOJI,
      icon: null,
      userAdded: true,
      fixedAlong: meters,
      ...pos,
    });
    $('#add-point-form').reset();
    recompute();

    const row = document.querySelector(`#points-table tr[data-key="p${index}"]`);
    if (row) {
      row.classList.add('just-added');
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => row.classList.remove('just-added'), 2500);
    }
    $('#add-preview').textContent = `✓ Added at ${formatKm(meters)}.`;
  }

  function deletePoint(pointIndex) {
    const added = sessionAdded(pointIndex);
    if (added) state.added = state.added.filter((a) => a !== added);
    else state.deleted.add(pointIndex);
    state.overrides.delete(pointIndex);
    state.comments.delete(pointIndex);
    recompute();
  }

  // ---------------------------------------------------------------- distance line

  function niceStep(rough) {
    const pow = 10 ** Math.floor(Math.log10(rough));
    const f = rough / pow;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
  }

  const markerTitle = (r) => escapeHtml(`${r.name} – ${formatDistance(r.cumulative)}\n📍 ${formatCoords(r)}${r.comment ? `\n💬 ${r.comment}` : ''}`);

  function renderLine() {
    if (!state.route || state.view !== 'line') return;
    const { rows, total } = state.route;
    const container = $('#line-scroll');
    const width = Math.max(600, Math.round((container.clientWidth || 1000) * state.zoom));
    const margin = { left: 50, right: 50 };
    const innerW = width - margin.left - margin.right;
    const xOf = (d) => margin.left + (total > 0 ? (d / total) * innerW : 0);
    state.lineGeom = { xOf };

    const ICON = 28;
    const LANE_H = 50;
    const MIN_GAP = 40;
    const MAX_LANES = 10;

    // Stagger icons that would overlap into separate lanes.
    const lanesLastX = [];
    const markers = [];
    rows.forEach((r, i) => {
      if (r.kind !== 'point' || !hasIcon(r)) return;
      const x = xOf(r.cumulative);
      let lane = lanesLastX.findIndex((lx) => x - lx >= MIN_GAP);
      if (lane === -1) {
        if (lanesLastX.length < MAX_LANES) lane = lanesLastX.push(x) - 1;
        else lane = lanesLastX.indexOf(Math.min(...lanesLastX));
      }
      lanesLastX[lane] = x;
      markers.push({ row: r, i, x, lane });
    });

    const laneCount = Math.max(1, lanesLastX.length);
    const lineY = 30 + laneCount * LANE_H + 20;
    const height = lineY + 60;

    const parts = [];
    const step = niceStep(total / Math.max(2, innerW / 90));
    for (let d = 0; d <= total + 1e-6; d += step) {
      const x = xOf(d);
      parts.push(`<line x1="${x}" x2="${x}" y1="${lineY}" y2="${lineY + 8}" stroke="#9ca3af"/>`);
      parts.push(`<text x="${x}" y="${lineY + 24}" font-size="11" text-anchor="middle" fill="#6b7280">${formatDistance(d)}</text>`);
    }

    // Base line and endpoints.
    parts.push(`<line x1="${xOf(0)}" x2="${xOf(total)}" y1="${lineY}" y2="${lineY}" stroke="#0b6bcb" stroke-width="5" stroke-linecap="round"/>`);
    if (state.route.mode === 'track') {
      for (const g of state.route.gaps) {
        const x = xOf(g.along);
        parts.push(`<line x1="${x}" x2="${x}" y1="${lineY - 9}" y2="${lineY + 9}" stroke="#fff" stroke-width="3"><title>New track segment (jump of ${formatDistance(g.jump)} not counted)</title></line>`);
      }
    }
    parts.push(`<circle cx="${xOf(0)}" cy="${lineY}" r="7" fill="#16a34a" stroke="#fff" stroke-width="2"><title>Start – 0 m</title></circle>`);
    parts.push(`<circle cx="${xOf(total)}" cy="${lineY}" r="7" fill="#dc2626" stroke="#fff" stroke-width="2"><title>End – ${formatDistance(total)}</title></circle>`);
    parts.push(`<text x="${xOf(0)}" y="${lineY + 44}" font-size="12" font-weight="600" text-anchor="middle" fill="#16a34a">Start</text>`);
    parts.push(`<text x="${xOf(total)}" y="${lineY + 44}" font-size="12" font-weight="600" text-anchor="middle" fill="#dc2626">End ${formatDistance(total)}</text>`);

    const plainCount = rows.filter((r) => r.kind === 'point' && !hasIcon(r)).length;
    $('#plain-count').textContent = `(${plainCount})`;
    $('#show-plain').closest('.toggle').classList.toggle('disabled', plainCount === 0);
    if ($('#show-plain').checked) {
      rows.forEach((r, i) => {
        if (r.kind === 'point' && !hasIcon(r)) {
          const x = xOf(r.cumulative);
          const badge = r.comment ? `<text x="${x}" y="${lineY - 10}" font-size="11" text-anchor="middle">💬</text>` : '';
          parts.push(
            `<g class="marker plain-point${state.selected === i ? ' selected' : ''}" data-row="${i}">` +
              `<title>${markerTitle(r)}</title>${badge}` +
              `<circle cx="${x}" cy="${lineY}" r="4" fill="#fff" stroke="#374151" stroke-width="1.5"/>` +
            '</g>'
          );
        }
      });
    }

    // Stems first so icons are drawn on top of them.
    for (const m of markers) {
      const top = lineY - 30 - m.lane * LANE_H;
      parts.push(`<line x1="${m.x}" x2="${m.x}" y1="${top}" y2="${lineY}" stroke="#94a3b8" stroke-dasharray="2 2"/>`);
      parts.push(`<circle cx="${m.x}" cy="${lineY}" r="3.5" fill="#1f2937"/>`);
    }
    for (const m of markers) {
      const r = m.row;
      const cy = lineY - 30 - m.lane * LANE_H - ICON / 2;
      const selected = state.selected === m.i ? ' selected' : '';
      const content = r.icon
        ? svgIconImage(r.icon, m.x - ICON / 2, cy - ICON / 2, ICON)
        : `<text x="${m.x}" y="${cy + 7}" font-size="20" text-anchor="middle">${escapeHtml(r.emoji)}</text>`;
      const emojiBadge = r.icon && r.emoji
        ? `<text x="${m.x + ICON / 2 - 2}" y="${cy + ICON / 2}" font-size="12" text-anchor="middle">${escapeHtml(r.emoji)}</text>`
        : '';
      const commentBadge = r.comment
        ? `<text class="comment-badge" x="${m.x - ICON / 2 + 2}" y="${cy + ICON / 2}" font-size="12" text-anchor="middle">💬</text>`
        : '';
      parts.push(
        `<g class="marker${selected}" data-row="${m.i}" tabindex="0">` +
          `<title>${markerTitle(r)}</title>` +
          `<rect class="marker-bg" x="${m.x - ICON / 2 - 3}" y="${cy - ICON / 2 - 3}" width="${ICON + 6}" height="${ICON + 6}" rx="6" fill="transparent" stroke="transparent"/>` +
          content + emojiBadge + commentBadge +
          `<text x="${m.x}" y="${cy - ICON / 2 - 6}" font-size="10" text-anchor="middle" fill="#374151">${formatDistance(r.cumulative)}</text>` +
        '</g>'
      );
    }

    container.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
    renderDetails();
  }

  function renderDetails() {
    const el = $('#line-details');
    const r = state.selected != null ? state.route.rows[state.selected] : null;

    // Keep an unsaved comment across re-renders (zoom, resize, other edits) of the same point.
    const oldInput = $('#comment-input');
    const draft = oldInput && !state.discardDraft && oldInput.dataset.key === selectedKey()
      ? { value: oldInput.value, focused: document.activeElement === oldInput, start: oldInput.selectionStart, end: oldInput.selectionEnd }
      : null;
    state.discardDraft = false;
    if (!r) {
      el.textContent = 'Select an icon on the line to see its details and add a comment.';
      return;
    }
    const editor = r.kind === 'point'
      ? '<div class="comment-editor">' +
          `<label for="comment-input">💬 Comment${r.commentEdited ? ' <span class="edited-tag">changed</span>' : ''}</label>` +
          `<textarea id="comment-input" data-key="${selectedKey()}" rows="2" placeholder="Add a comment about this point…">${escapeHtml(r.comment)}</textarea>` +
          '<div class="comment-buttons">' +
            '<button type="button" id="comment-save" class="btn btn-primary">Save comment</button>' +
            (r.comment ? '<button type="button" id="comment-delete" class="btn">Delete comment</button>' : '') +
            '<span class="hint">Ctrl+Enter to save</span>' +
          '</div>' +
        '</div>'
      : '';
    el.innerHTML =
      `<h3>${iconHtml(r, 22)}${escapeHtml(r.name)}${state.pinned ? ' <span class="pin" title="Selected – click an empty part of the line to release">📌</span>' : ''}</h3>` +
      `<div>Distance from start: <strong>${formatDistance(r.cumulative)}</strong> · from previous point: <strong>${formatDistance(r.leg)}</strong>` +
      (r.alt != null ? ` · elevation: <strong>${Math.round(r.alt)} m</strong>` : '') + '</div>' +
      `<div>Coordinates (lat, lon): <strong class="coords">${formatCoords(r)}</strong></div>` +
      (r.description ? `<div class="desc">${escapeHtml(r.description)}</div>` : '') +
      editor;

    const input = $('#comment-input');
    if (draft && input) {
      input.value = draft.value;
      if (draft.focused) {
        input.focus();
        input.setSelectionRange(draft.start, draft.end);
      }
    }
  }

  function selectRow(rowIndex, pin) {
    commitPendingComment();
    state.selected = rowIndex;
    state.pinned = pin;
    document.querySelectorAll('#line-scroll .marker.selected').forEach((m) => m.classList.remove('selected'));
    const g = document.querySelector(`#line-scroll .marker[data-row="${rowIndex}"]`);
    if (g) g.classList.add('selected');
    renderDetails();
    notifyViews();
  }

  function selectFromEvent(e) {
    const g = e.target.closest('.marker');
    if (e.type === 'mouseover') {
      if (g && !state.pinned && Number(g.dataset.row) !== state.selected) selectRow(Number(g.dataset.row), false);
      return;
    }
    if (g) {
      selectRow(Number(g.dataset.row), true);
    } else if (state.pinned && e.type === 'click') {
      commitPendingComment();
      state.pinned = false;
      renderDetails();
    }
  }

  // ---------------------------------------------------------------- comments

  function setComment(pointIndex, text) {
    const value = text.trim();
    const added = sessionAdded(pointIndex);
    if (added) {
      added.comment = value;
      recompute();
      return;
    }
    const original = state.parsed.points[pointIndex].comment || '';
    if (value === original) state.comments.delete(pointIndex);
    else state.comments.set(pointIndex, value);
    recompute();
  }

  /** Saves the text typed in the comment box if it differs from the selected point's comment. */
  function commitPendingComment() {
    const input = $('#comment-input');
    const row = state.route && state.selected != null ? state.route.rows[state.selected] : null;
    if (!input || !row || row.kind !== 'point') return;
    if (input.value.trim() !== (row.comment || '')) setComment(row.index, input.value);
  }

  function saveCommentFromEditor(text) {
    const row = state.route.rows[state.selected];
    if (!row || row.kind !== 'point') return;
    state.discardDraft = true;
    setComment(row.index, text);
    const buttons = document.querySelector('#line-details .comment-buttons');
    if (buttons) buttons.insertAdjacentHTML('beforeend', `<span class="saved-note">✓ ${text.trim() ? 'Saved' : 'Deleted'}</span>`);
  }

  function focusCommentEditor() {
    const input = $('#comment-input');
    if (!input) return;
    input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // ---------------------------------------------------------------- icon editing

  const iconKey = (v) => {
    const c = v.icon && v.icon.color;
    return [v.icon ? v.icon.src : '', c ? [c.r, c.g, c.b, c.a].join(',') : '', v.emoji || ''].join('|');
  };

  /** Icons available for adding: those already used in the file, then a set of common emojis. */
  function iconChoices() {
    const choices = new Map();
    for (const p of state.parsed.points) {
      if (hasIcon(p) && !choices.has(iconKey(p))) choices.set(iconKey(p), { icon: p.icon, emoji: p.emoji, source: p.placemark, fromFile: true });
    }
    for (const emoji of EXTRA_EMOJIS) {
      const choice = { icon: null, emoji, source: null };
      if (!choices.has(iconKey(choice))) choices.set(iconKey(choice), choice);
    }
    return [...choices.values()];
  }

  function setPointIcon(pointIndex, value) {
    const original = state.parsed.points.find((p) => p.index === pointIndex);
    const next = { icon: value.icon || null, emoji: value.emoji || '', source: value.source ?? null };
    const originalValue = { icon: original.icon || null, emoji: original.emoji || '' };
    if (iconKey(next) === iconKey(originalValue)) state.overrides.delete(pointIndex);
    else state.overrides.set(pointIndex, next);
    recompute();
  }

  /** Opens the icon picker below the given viewport rectangle (e.g. a button's bounding box). */
  function openPicker(rect, pointIndex) {
    const picker = $('#icon-picker');
    const choices = iconChoices();
    state.pickerChoices = choices;
    state.pickerPoint = pointIndex;
    const renderGroup = (title, list) => list.length
      ? `<p class="title">${title}</p><div class="options">` +
        list.map((c) => `<button type="button" data-choice="${choices.indexOf(c)}" title="${escapeHtml(c.emoji || 'Icon')}">${iconHtml(c, 24)}</button>`).join('') +
        '</div>'
      : '';
    picker.innerHTML =
      renderGroup('Icons from this file', choices.filter((c) => c.fromFile)) +
      renderGroup('Other icons', choices.filter((c) => !c.fromFile));
    picker.hidden = false;

    const left = Math.min(rect.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - picker.offsetWidth - 8);
    picker.style.left = `${Math.max(8, left)}px`;
    picker.style.top = `${rect.bottom + window.scrollY + 4}px`;
    picker.querySelector('button').focus();
  }

  function closePicker() {
    $('#icon-picker').hidden = true;
    state.pickerPoint = null;
  }

  // ---------------------------------------------------------------- distance line context menu

  const NEAREST_POINT_PX = 25;

  /** Finds the point without icon closest to an x position on the line, within NEAREST_POINT_PX. */
  function nearestPlainRow(x) {
    const { xOf } = state.lineGeom;
    let best = null;
    state.route.rows.forEach((r, i) => {
      if (r.kind !== 'point' || hasIcon(r)) return;
      const d = Math.abs(xOf(r.cumulative) - x);
      if (d <= NEAREST_POINT_PX && (!best || d < best.d)) best = { i, d };
    });
    return best ? best.i : null;
  }

  function openContextMenu(e) {
    const svg = e.target.closest('svg');
    if (!svg || !state.route) return;
    e.preventDefault();
    closePicker();

    const marker = e.target.closest('.marker');
    const rowIndex = marker ? Number(marker.dataset.row) : nearestPlainRow(e.clientX - svg.getBoundingClientRect().left);
    const row = rowIndex != null ? state.route.rows[rowIndex] : null;
    const label = row ? `${escapeHtml(row.name)} · ${formatDistance(row.cumulative)}` : '';
    let items;
    if (!row) {
      items = `<div class="menu-note">No point here.${$('#show-plain').checked ? '' : '<br>Tick “Show points without icon” to see all points.'}</div>`;
    } else {
      selectRow(rowIndex, true);
      const restore = row.edited ? '<button type="button" role="menuitem" data-action="restore">↺ Restore original icon</button>' : '';
      const comment = `<button type="button" role="menuitem" data-action="comment">💬 ${row.comment ? 'Edit comment…' : 'Add comment…'}</button>`;
      const iconActions = row.userAdded
        ? '<button type="button" role="menuitem" data-action="delete">🗑 Delete added point</button>'
        : hasIcon(row)
          ? '<button type="button" role="menuitem" data-action="change">✎ Change icon…</button>' +
            '<button type="button" role="menuitem" data-action="remove">✕ Remove icon</button>'
          : '<button type="button" role="menuitem" data-action="add">+ Add icon…</button>';
      items = `<div class="menu-title">${hasIcon(row) ? iconHtml(row, 18) : ''}${label}</div>` +
        iconActions + restore + '<div class="menu-sep"></div>' + comment;
    }

    const menu = $('#context-menu');
    menu.innerHTML = items;
    menu.hidden = false;
    state.menuPoint = row ? row.index : null;
    const maxLeft = window.scrollX + document.documentElement.clientWidth - menu.offsetWidth - 8;
    const maxTop = window.scrollY + document.documentElement.clientHeight - menu.offsetHeight - 8;
    menu.style.left = `${Math.max(8, Math.min(e.pageX, maxLeft))}px`;
    menu.style.top = `${Math.max(8, Math.min(e.pageY, maxTop))}px`;
    state.menuAnchor = { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY };
    const first = menu.querySelector('button');
    if (first) first.focus();
  }

  function closeContextMenu() {
    $('#context-menu').hidden = true;
  }

  function handleMenuAction(action) {
    const pointIndex = state.menuPoint;
    closeContextMenu();
    if (pointIndex == null) return;
    if (action === 'remove') setPointIcon(pointIndex, { icon: null, emoji: '' });
    else if (action === 'delete') deletePoint(pointIndex);
    else if (action === 'restore') {
      state.overrides.delete(pointIndex);
      recompute();
    } else if (action === 'add' || action === 'change') openPicker(state.menuAnchor, pointIndex);
    else if (action === 'comment') focusCommentEditor();
  }

  // ---------------------------------------------------------------- saving

  function splitFileName(name) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot) } : { base: name, ext: '' };
  }

  async function buildEditedFile() {
    const edits = new Map();
    const editFor = (pointIndex) => {
      const placemark = state.parsed.points[pointIndex].placemark;
      if (!edits.has(placemark)) edits.set(placemark, {});
      return edits.get(placemark);
    };
    for (const [pointIndex, ov] of state.overrides) editFor(pointIndex).icon = { source: ov.source, emoji: ov.emoji };
    for (const [pointIndex, text] of state.comments) editFor(pointIndex).comment = text;
    for (const pointIndex of state.deleted) editFor(pointIndex).delete = true;
    const additions = state.added.map(({ name, description, emoji, comment, lat, lon, alt }) => ({ name, description, emoji, comment, lat, lon, alt }));
    const { isKmz, kmlText, entries, docPath } = state.source;
    const newKml = edits.size || additions.length ? KmlTools.applyEdits(kmlText, edits, additions) : kmlText;
    if (!isKmz) return new Blob([newKml], { type: 'application/vnd.google-earth.kml+xml' });

    const out = new Map();
    out.set(docPath, new TextEncoder().encode(newKml));
    for (const [path, data] of entries) if (path !== docPath) out.set(path, data);
    return KmzReader.writeZip(out);
  }

  function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function openSaveDialog() {
    if (state.view === 'line') commitPendingComment();
    const { base, ext } = splitFileName(state.fileName);
    const summary = changesSummary();
    $('#save-info').textContent = summary
      ? `A copy of “${state.fileName}” with ${summary} will be saved as ${ext.slice(1).toUpperCase()}. The original file is not modified.`
      : `There are no changes: the new file will be an identical copy of “${state.fileName}”.`;
    $('#save-ext').textContent = ext;
    $('#save-name').value = base + '_edited';
    $('#save-error').hidden = true;
    $('#save-dialog').showModal();
    $('#save-name').select();
  }

  async function submitSave(e) {
    e.preventDefault();
    const { base, ext } = splitFileName(state.fileName);
    let name = $('#save-name').value.trim();
    if (ext && name.toLowerCase().endsWith(ext.toLowerCase())) name = name.slice(0, -ext.length).trim();
    const error = !name
      ? 'Please enter a file name.'
      : /[\\/:*?"<>|]/.test(name)
        ? 'The name cannot contain any of these characters: \\ / : * ? " < > |'
        : name.toLowerCase() === base.toLowerCase()
          ? 'Please choose a name different from the original file.'
          : '';
    if (error) {
      $('#save-error').textContent = error;
      $('#save-error').hidden = false;
      return;
    }
    try {
      downloadBlob(await buildEditedFile(), name + ext);
      $('#save-dialog').close();
    } catch (err) {
      console.error(err);
      $('#save-error').textContent = 'Could not create the file: ' + (err.message || err);
      $('#save-error').hidden = false;
    }
  }

  // ---------------------------------------------------------------- wiring

  $('#save-as').addEventListener('click', openSaveDialog);
  $('#save-form').addEventListener('submit', submitSave);
  $('#save-cancel').addEventListener('click', () => $('#save-dialog').close());

  $('#points-table').addEventListener('click', (e) => {
    const btn = e.target.closest('.icon-edit');
    if (!btn) return;
    e.stopPropagation();
    const pointIndex = Number(btn.dataset.point);
    if (btn.dataset.action === 'delete') {
      closePicker();
      deletePoint(pointIndex);
    } else if (btn.dataset.action === 'remove') {
      closePicker();
      setPointIcon(pointIndex, { icon: null, emoji: '' });
    } else if (state.pickerPoint === pointIndex && !$('#icon-picker').hidden) {
      closePicker();
    } else {
      openPicker(btn.getBoundingClientRect(), pointIndex);
    }
  });

  $('#icon-picker').addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.target.closest('button[data-choice]');
    if (!btn) return;
    const pointIndex = state.pickerPoint;
    closePicker();
    setPointIcon(pointIndex, state.pickerChoices[Number(btn.dataset.choice)]);
  });

  $('#line-scroll').addEventListener('contextmenu', openContextMenu);
  $('#line-scroll').addEventListener('scroll', closeContextMenu);
  $('#context-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.target.closest('button[data-action]');
    if (btn) handleMenuAction(btn.dataset.action);
  });
  $('#context-menu').addEventListener('contextmenu', (e) => e.preventDefault());

  document.addEventListener('click', () => {
    if (!$('#icon-picker').hidden) closePicker();
    closeContextMenu();
  });
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('#line-scroll svg')) closeContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closePicker();
    closeContextMenu();
  });

  $('#reset-icons').addEventListener('click', () => {
    state.overrides = new Map();
    state.comments = new Map();
    state.added = [];
    state.deleted = new Set();
    state.discardDraft = true;
    recompute();
  });

  $('#add-point-form').addEventListener('submit', addPointFromForm);
  $('#add-km').addEventListener('input', updateAddPreview);

  $('#file-input').addEventListener('change', (e) => {
    handleFile(e.target.files[0]);
    e.target.value = '';
  });

  const drop = $('#drop-zone');
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => {
    e.preventDefault();
    drop.classList.add('dragover');
  }));
  ['dragleave', 'dragend'].forEach((t) => document.addEventListener(t, (e) => {
    if (!e.relatedTarget) drop.classList.remove('dragover');
  }));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    handleFile(e.dataTransfer.files[0]);
  });

  // Delegated, because the map module adds tabs later (the Offline tab appears once map/tile/tiles.js has loaded).
  $('.tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab && !tab.disabled) setView(tab.dataset.view);
  });
  window.addEventListener('hashchange', () => setView(viewFromHash()));
  // The Offline page is added once map/tile/tiles.js has loaded: open it if the address asks for it.
  document.addEventListener('svomaps:viewadded', () => setView(viewFromHash()));
  setView(viewFromHash());
  document.addEventListener('svomaps:select', (e) => selectRow(e.detail.rowIndex, true));
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', recompute));

  $('#zoom').addEventListener('input', (e) => {
    state.zoom = Number(e.target.value);
    $('#zoom-value').textContent = state.zoom + '×';
    renderLine();
  });
  $('#show-plain').addEventListener('change', () => {
    const r = state.selected != null && state.route.rows[state.selected];
    if (r && !hasIcon(r) && !$('#show-plain').checked) {
      commitPendingComment();
      state.selected = null;
      state.pinned = false;
    }
    renderLine();
  });
  $('#line-details').addEventListener('click', (e) => {
    if (e.target.id === 'comment-save') saveCommentFromEditor($('#comment-input').value);
    else if (e.target.id === 'comment-delete') saveCommentFromEditor('');
  });
  $('#line-details').addEventListener('keydown', (e) => {
    if (e.target.id === 'comment-input' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveCommentFromEditor(e.target.value);
    }
  });
  $('#line-details').addEventListener('focusin', (e) => {
    if (e.target.id === 'comment-input') state.pinned = true;
  });
  $('#line-scroll').addEventListener('click', selectFromEvent);
  $('#line-scroll').addEventListener('mouseover', selectFromEvent);
  $('#line-scroll').addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && selectFromEvent(e));

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderLine, 150);
  });
})();
