// KML parsing (points, tracks, icon styles) and distance computations.
(function (global) {
  'use strict';

  const EARTH_RADIUS_M = 6371008.8;
  // ExtendedData field marking placemarks added by the user in this app.
  const ADDED_FLAG = 'svomaps_added';
  const toRad = (deg) => (deg * Math.PI) / 180;

  // ---------------------------------------------------------------- geometry

  function haversine(a, b) {
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** Projects p on segment a-b in a local planar approximation; returns fraction t and offset in meters. */
  function projectOnSegment(p, a, b) {
    const cosLat = Math.cos(toRad(a.lat));
    const bx = toRad(b.lon - a.lon) * cosLat * EARTH_RADIUS_M;
    const by = toRad(b.lat - a.lat) * EARTH_RADIUS_M;
    const px = toRad(p.lon - a.lon) * cosLat * EARTH_RADIUS_M;
    const py = toRad(p.lat - a.lat) * EARTH_RADIUS_M;
    const len2 = bx * bx + by * by;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
    return { t, offset: Math.hypot(px - t * bx, py - t * by) };
  }

  /**
   * Concatenates track parts into a single polyline with cumulative distances.
   * The jump between the end of one part and the start of the next is not counted:
   * separate LineStrings are separate recordings (e.g. one per day).
   */
  function buildTrack(parts) {
    const coords = [];
    const partStarts = new Set();
    const gaps = [];
    for (const part of parts) {
      if (coords.length) partStarts.add(coords.length);
      for (const c of part) coords.push(c);
    }
    const cumulative = [0];
    for (let i = 1; i < coords.length; i++) {
      const d = haversine(coords[i - 1], coords[i]);
      if (partStarts.has(i)) {
        gaps.push({ along: cumulative[i - 1], jump: d });
        cumulative.push(cumulative[i - 1]);
      } else {
        cumulative.push(cumulative[i - 1] + d);
      }
    }
    return { coords, cumulative, partStarts, gaps, parts: parts.length, length: cumulative[cumulative.length - 1] || 0 };
  }

  /**
   * Finds the distance along the track of a point. Prefers the closest match that is
   * not behind the previous point, so routes that pass the same spot twice stay ordered.
   */
  function locateOnTrack(track, p, minAlong) {
    const { coords, cumulative, partStarts } = track;
    let best = null;
    let bestForward = null;
    for (let i = 0; i < coords.length - 1; i++) {
      if (partStarts.has(i + 1)) continue;
      const { t, offset } = projectOnSegment(p, coords[i], coords[i + 1]);
      const along = cumulative[i] + t * (cumulative[i + 1] - cumulative[i]);
      if (!best || offset < best.offset) best = { along, offset };
      if (along >= minAlong && (!bestForward || offset < bestForward.offset)) bestForward = { along, offset };
    }
    if (!best) return { along: 0, offset: coords.length ? haversine(p, coords[0]) : 0 };
    const FORWARD_TOLERANCE_M = 30;
    return bestForward && bestForward.offset <= best.offset + FORWARD_TOLERANCE_M ? bestForward : best;
  }

  // ---------------------------------------------------------------- XML helpers

  const childrenByName = (el, name) => Array.from(el.children).filter((c) => c.localName === name);
  const firstChild = (el, name) => (el ? childrenByName(el, name)[0] || null : null);
  const childText = (el, name) => {
    const c = firstChild(el, name);
    return c ? c.textContent.trim() : '';
  };
  const descendants = (el, name) => Array.from(el.getElementsByTagNameNS('*', name));

  function parseCoordinates(text) {
    return text
      .trim()
      .split(/\s+/)
      .map((tuple) => tuple.split(',').map(Number))
      .filter((v) => v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]))
      .map(([lon, lat, alt]) => ({ lon, lat, alt: Number.isFinite(alt) ? alt : null }));
  }

  function parseGxTrack(trackEl) {
    return descendants(trackEl, 'coord')
      .map((c) => c.textContent.trim().split(/\s+/).map(Number))
      .filter((v) => v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]))
      .map(([lon, lat, alt]) => ({ lon, lat, alt: Number.isFinite(alt) ? alt : null }));
  }

  /** Converts KML color (aabbggrr hex) to {r,g,b,a} in 0..1. */
  function parseKmlColor(hex) {
    if (!/^[0-9a-f]{8}$/i.test(hex || '')) return null;
    const byte = (i) => parseInt(hex.substr(i, 2), 16) / 255;
    return { a: byte(0), b: byte(2), g: byte(4), r: byte(6) };
  }

  function htmlToText(html) {
    if (!html) return '';
    const withBreaks = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr)>/gi, '\n');
    const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
    return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---------------------------------------------------------------- styles

  function makeStyleResolver(doc) {
    const styles = new Map();
    const styleMaps = new Map();
    for (const s of descendants(doc, 'Style')) if (s.getAttribute('id')) styles.set(s.getAttribute('id'), s);
    for (const m of descendants(doc, 'StyleMap')) if (m.getAttribute('id')) styleMaps.set(m.getAttribute('id'), m);

    function iconFromStyle(styleEl) {
      const iconStyle = firstChild(styleEl, 'IconStyle');
      if (!iconStyle) return null;
      const href = childText(firstChild(iconStyle, 'Icon'), 'href');
      if (!href) return null;
      return { href, color: parseKmlColor(childText(iconStyle, 'color')) };
    }

    function resolveUrl(url, depth) {
      if (!url || depth > 5) return null;
      const id = url.includes('#') ? url.slice(url.lastIndexOf('#') + 1) : url;
      if (styles.has(id)) return iconFromStyle(styles.get(id));
      const map = styleMaps.get(id);
      if (!map) return null;
      const pairs = childrenByName(map, 'Pair');
      const pair = pairs.find((p) => childText(p, 'key') === 'normal') || pairs[0];
      if (!pair) return null;
      const inline = firstChild(pair, 'Style');
      return inline ? iconFromStyle(inline) : resolveUrl(childText(pair, 'styleUrl'), depth + 1);
    }

    return function resolvePlacemarkIcon(placemark) {
      const inline = firstChild(placemark, 'Style');
      return (inline && iconFromStyle(inline)) || resolveUrl(childText(placemark, 'styleUrl'), 0);
    };
  }

  // ---------------------------------------------------------------- parsing

  function readExtendedData(placemark) {
    const data = {};
    const ext = firstChild(placemark, 'ExtendedData');
    if (!ext) return data;
    for (const d of descendants(ext, 'Data')) data[d.getAttribute('name') || ''] = childText(d, 'value');
    for (const d of descendants(ext, 'SimpleData')) data[d.getAttribute('name') || ''] = d.textContent.trim();
    return data;
  }

  /**
   * Parses a KML document.
   * @param {string} text KML source
   * @param {(href: string) => string} resolveHref maps icon hrefs to displayable URLs (e.g. KMZ blobs)
   */
  function parseKml(text, resolveHref) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('The file is not valid KML/XML.');

    const resolveIcon = makeStyleResolver(doc);
    const docEl = descendants(doc, 'Document')[0];
    const points = [];
    const trackParts = [];

    for (const [placemarkIndex, pm] of descendants(doc, 'Placemark').entries()) {
      for (const ls of descendants(pm, 'LineString')) trackParts.push(parseCoordinates(childText(ls, 'coordinates')));
      for (const tr of descendants(pm, 'Track')) trackParts.push(parseGxTrack(tr));

      const pointEls = descendants(pm, 'Point');
      if (!pointEls.length) continue;

      const extended = readExtendedData(pm);
      const icon = resolveIcon(pm);
      if (icon) icon.src = resolveHref(icon.href);
      const description = extended.description || htmlToText(childText(pm, 'description'));

      for (const pointEl of pointEls) {
        const coord = parseCoordinates(childText(pointEl, 'coordinates'))[0];
        if (!coord) continue;
        points.push({
          index: points.length,
          placemark: placemarkIndex,
          name: childText(pm, 'name'),
          description,
          emoji: extended.emoji || '',
          comment: extended.comment || '',
          userAdded: extended[ADDED_FLAG] === 'true',
          icon,
          ...coord,
        });
      }
    }

    return {
      name: childText(docEl, 'name'),
      points,
      track: buildTrack(trackParts.filter((p) => p.length > 1)),
    };
  }

  /**
   * Builds the ordered list of rows with leg/cumulative distances.
   * mode: 'track' (along the recorded path) or 'straight' (great-circle between consecutive rows).
   */
  function computeRoute(parsed, mode) {
    const { points, track } = parsed;
    const hasTrack = track.coords.length > 1;
    let rows;

    if (hasTrack) {
      let minAlong = 0;
      const located = points.map((p) => {
        // Points added at a given distance keep it exactly, even where the track passes the same spot twice.
        if (p.fixedAlong != null) return { ...p, along: p.fixedAlong, offTrack: 0 };
        const loc = locateOnTrack(track, p, minAlong);
        minAlong = loc.along;
        return { ...p, along: loc.along, offTrack: loc.offset };
      });
      located.sort((a, b) => a.along - b.along || a.index - b.index);
      const first = track.coords[0];
      const last = track.coords[track.coords.length - 1];
      rows = [
        { kind: 'start', name: 'Track start', ...first, along: 0 },
        ...located.map((p) => ({ kind: 'point', ...p })),
        { kind: 'end', name: 'Track end', ...last, along: track.length },
      ];
    } else {
      rows = points.map((p) => ({ kind: 'point', ...p }));
    }

    const useTrack = hasTrack && mode !== 'straight';
    let total = 0;
    rows.forEach((row, i) => {
      row.leg = i === 0 ? 0 : useTrack ? row.along - rows[i - 1].along : haversine(rows[i - 1], row);
      total += row.leg;
      row.cumulative = useTrack ? row.along : total;
    });

    return { rows, total, hasTrack, mode: useTrack ? 'track' : 'straight', trackLength: track.length, gaps: hasTrack ? track.gaps : [] };
  }

  /**
   * Position on the track at a distance (meters) from the start, interpolated between
   * track points. Returns null if there is no track or the distance is out of range.
   */
  function pointAtDistance(track, along) {
    const { coords, cumulative, partStarts } = track;
    if (coords.length < 2 || !(along >= 0) || along > track.length) return null;
    for (let i = 0; i < coords.length - 1; i++) {
      if (partStarts.has(i + 1)) continue;
      if (along > cumulative[i + 1]) continue;
      const segment = cumulative[i + 1] - cumulative[i];
      const t = segment > 0 ? (along - cumulative[i]) / segment : 0;
      const a = coords[i];
      const b = coords[i + 1];
      return {
        lat: a.lat + t * (b.lat - a.lat),
        lon: a.lon + t * (b.lon - a.lon),
        alt: a.alt != null && b.alt != null ? a.alt + t * (b.alt - a.alt) : null,
      };
    }
    const last = coords[coords.length - 1];
    return { lat: last.lat, lon: last.lon, alt: last.alt };
  }

  // ---------------------------------------------------------------- export

  const NO_ICON_STYLE_ID = 'svomaps-no-icon';
  // Elements that follow styleUrl/Style inside a Placemark in the KML schema order.
  const AFTER_STYLE = new Set(['Region', 'ExtendedData', 'Point', 'LineString', 'LinearRing', 'Polygon', 'MultiGeometry', 'Model', 'Track', 'MultiTrack']);

  const isStyleNode = (c) => c.localName === 'styleUrl' || c.localName === 'Style';

  /** Inserts nodes before anchor, each followed by the anchor's indentation so the file stays readable. */
  function insertIndented(parent, nodes, anchor) {
    const prev = anchor ? anchor.previousSibling : parent.lastChild;
    const indent = prev && prev.nodeType === Node.TEXT_NODE && /^\s+$/.test(prev.data) ? prev.data : '';
    for (const n of nodes) {
      parent.insertBefore(n, anchor);
      if (indent) parent.insertBefore(parent.ownerDocument.createTextNode(indent), anchor);
    }
  }

  /** Replaces a placemark's styleUrl/Style children with the given nodes. */
  function replaceStyleNodes(pm, nodes) {
    const old = Array.from(pm.children).filter(isStyleNode);
    const anchor = old[0] || Array.from(pm.children).find((c) => AFTER_STYLE.has(c.localName)) || null;
    insertIndented(pm, nodes, anchor);
    for (const el of old) {
      const next = el.nextSibling;
      if (next && next.nodeType === Node.TEXT_NODE && /^\s+$/.test(next.data)) pm.removeChild(next);
      pm.removeChild(el);
    }
  }

  /** Sets <ExtendedData><Data name="…"><value>…</value></Data>; an empty value removes the field if removeIfEmpty. */
  function setDataField(doc, pm, name, text, removeIfEmpty) {
    const ns = pm.namespaceURI;
    let ext = firstChild(pm, 'ExtendedData');
    let data = ext && childrenByName(ext, 'Data').find((d) => d.getAttribute('name') === name);
    if (!text && removeIfEmpty) {
      if (data) {
        const prev = data.previousSibling;
        if (prev && prev.nodeType === Node.TEXT_NODE && /^\s+$/.test(prev.data)) ext.removeChild(prev);
        ext.removeChild(data);
      }
      return;
    }
    if (!data) {
      if (!text) return;
      if (!ext) {
        ext = doc.createElementNS(ns, 'ExtendedData');
        const geometry = Array.from(pm.children).find((c) => AFTER_STYLE.has(c.localName) && c.localName !== 'Region') || null;
        insertIndented(pm, [ext], geometry);
      }
      data = doc.createElementNS(ns, 'Data');
      data.setAttribute('name', name);
      const last = Array.from(ext.children).pop();
      if (last) {
        const prev = last.previousSibling;
        const ref = last.nextSibling;
        if (prev && prev.nodeType === Node.TEXT_NODE && /^\s+$/.test(prev.data)) ext.insertBefore(doc.createTextNode(prev.data), ref);
        ext.insertBefore(data, ref);
      } else {
        ext.appendChild(data);
      }
    }
    let value = firstChild(data, 'value');
    if (!value) value = data.appendChild(doc.createElementNS(ns, 'value'));
    value.textContent = text;
  }

  function setEmoji(doc, pm, emoji) {
    setDataField(doc, pm, 'emoji', emoji, false);

    // Google My Maps also repeats the ExtendedData inside the HTML description ("emoji: ⏱️").
    const desc = firstChild(pm, 'description');
    if (desc && /emoji:/.test(desc.textContent)) {
      const text = desc.textContent.replace(/emoji:[^<\n]*/, `emoji: ${emoji}`);
      const wasCdata = Array.from(desc.childNodes).some((n) => n.nodeType === Node.CDATA_SECTION_NODE);
      desc.textContent = '';
      desc.appendChild(wasCdata ? doc.createCDATASection(text) : doc.createTextNode(text));
    }
  }

  const escapeXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  /** Appends new point placemarks after the last existing placemark, using the file's indentation. */
  function appendPlacemarks(doc, additions) {
    const ns = doc.documentElement.namespaceURI;
    const existing = descendants(doc, 'Placemark');
    const last = existing[existing.length - 1] || null;
    const parent = last ? last.parentNode : descendants(doc, 'Document')[0] || doc.documentElement;
    const prev = last && last.previousSibling;
    const lineIndent = prev && prev.nodeType === Node.TEXT_NODE && /^\s+$/.test(prev.data) ? prev.data : '\n  ';
    const ind = lineIndent.replace(/^[\r\n]+/, '');

    for (const a of additions) {
      const data = [['emoji', a.emoji], ['comment', a.comment], [ADDED_FLAG, 'true']]
        .filter(([, v]) => v)
        .map(([k, v]) => `\n${ind}    <Data name="${k}"><value>${escapeXml(v)}</value></Data>`)
        .join('');
      const coords = `${a.lon.toFixed(6)},${a.lat.toFixed(6)}` + (a.alt != null ? `,${a.alt.toFixed(1)}` : '');
      const xml =
        `<Placemark xmlns="${ns}">` +
        `\n${ind}  <name>${escapeXml(a.name)}</name>` +
        (a.description ? `\n${ind}  <description>${escapeXml(a.description)}</description>` : '') +
        `\n${ind}  <ExtendedData>${data}\n${ind}  </ExtendedData>` +
        `\n${ind}  <Point>\n${ind}    <coordinates>${coords}</coordinates>\n${ind}  </Point>` +
        `\n${ind}</Placemark>`;
      const node = doc.importNode(new DOMParser().parseFromString(xml, 'application/xml').documentElement, true);
      node.removeAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns');
      const ref = last ? last.nextSibling : null;
      parent.insertBefore(doc.createTextNode(lineIndent), ref);
      parent.insertBefore(node, ref);
    }
  }

  /**
   * Returns a copy of the KML source with some placemarks changed, deleted or added.
   * @param {string} text original KML source
   * @param {Map<number, {icon?: {source: number|null, emoji: string}, comment?: string, delete?: boolean}>} edits
   *   placemark index -> changes. icon.source is the index of a placemark whose style is copied,
   *   or null for "no icon image". An empty comment removes the comment field.
   * @param {Array<{name: string, description?: string, emoji: string, comment: string, lat: number, lon: number, alt: number|null}>} additions
   *   new points, saved with a flag so they are recognised as user-added when the file is opened again.
   */
  function applyEdits(text, edits, additions = []) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const original = new DOMParser().parseFromString(text, 'application/xml');
    const placemarks = descendants(doc, 'Placemark');
    const originalPlacemarks = descendants(original, 'Placemark');
    const ns = doc.documentElement.namespaceURI;

    if ([...edits.values()].some((e) => e.icon && e.icon.source == null) && !descendants(doc, 'Style').some((s) => s.getAttribute('id') === NO_ICON_STYLE_ID)) {
      const container = descendants(doc, 'Document')[0] || doc.documentElement;
      const style = doc.createElementNS(ns, 'Style');
      style.setAttribute('id', NO_ICON_STYLE_ID);
      const iconStyle = style.appendChild(doc.createElementNS(ns, 'IconStyle'));
      iconStyle.appendChild(doc.createElementNS(ns, 'scale')).textContent = '0';
      iconStyle.appendChild(doc.createElementNS(ns, 'Icon'));
      const firstFeature = Array.from(container.children).find((c) => ['Style', 'StyleMap', 'Placemark', 'Folder', 'Document'].includes(c.localName)) || null;
      insertIndented(container, [style], firstFeature);
    }

    for (const [index, edit] of edits) {
      const pm = placemarks[index];
      if (!pm) continue;
      if (edit.icon) {
        const { source, emoji } = edit.icon;
        let nodes;
        if (source != null && originalPlacemarks[source]) {
          nodes = Array.from(originalPlacemarks[source].children).filter(isStyleNode).map((c) => doc.importNode(c, true));
        } else {
          const url = doc.createElementNS(ns, 'styleUrl');
          url.textContent = '#' + NO_ICON_STYLE_ID;
          nodes = [url];
        }
        replaceStyleNodes(pm, nodes);
        setEmoji(doc, pm, emoji || '');
      }
      if (edit.comment !== undefined) setDataField(doc, pm, 'comment', edit.comment, true);
    }

    if (additions.length) appendPlacemarks(doc, additions);

    // Deletions last, so placemark indexes stay valid for the edits above.
    for (const [index, edit] of edits) {
      const pm = placemarks[index];
      if (!pm || !edit.delete) continue;
      const prev = pm.previousSibling;
      if (prev && prev.nodeType === Node.TEXT_NODE && /^\s+$/.test(prev.data)) prev.remove();
      pm.remove();
    }

    const xml = new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, '');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml + '\n';
  }

  global.KmlTools = { parseKml, computeRoute, haversine, applyEdits, pointAtDistance };
})(window);
