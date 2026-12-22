// Avencha area-map generator.
// Draws a stylised, two-tone map (navy background, blue linework, no text) from
// OpenStreetMap data, in the style of the hand-made Avencha stop maps.
//
//   const canvas = await AvenchaMapArt.render({ south, west, north, east }, options)
//
// Data: OpenStreetMap via the Overpass API (© OpenStreetMap contributors, ODbL).
// Works in the browser (window.AvenchaMapArt). Pure helpers are exported for Node tests.
(function (root) {
  'use strict';

  const DEFAULTS = {
    size: 1024,              // output is a square, size x size px
    background: '#061831',   // Avencha "Navy Night"
    line: '#4AAEEB',
    tracks: true,            // walking tracks, paths and 4WD tracks (dashed)
    streams: true,           // small creeks and streams
    smooth: true,            // softly round off corners, like the hand-made maps
  };

  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];

  // Line widths at a 1024px output; scaled for other sizes.
  const STYLE = {
    water:  { fill: true },
    river:  { width: 4.5 },
    stream: { width: 1.6, alpha: 0.85 },
    track:  { width: 1.6, dash: [7, 6], alpha: 0.85 },
    service:{ width: 1.4, alpha: 0.8 },
    minor:  { width: 2.2 },
    medium: { width: 3.6 },
    major:  { width: 6.0 },
  };
  const DRAW_ORDER = ['water', 'stream', 'river', 'track', 'service', 'minor', 'medium', 'major'];
  // Leave out very short bits (garden paths, car-park loops) that read as speckle. px at 1024.
  const MIN_LENGTH = { track: 60, service: 30, stream: 40, minor: 12 };
  const MIN_WATER_AREA = 60; // px² at 1024

  const pathLength = (p) => { let L = 0; for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return L; };
  const polygonArea = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(a / 2); };

  function classify(tags) {
    if (!tags) return null;
    const h = tags.highway;
    if (h) {
      if (/^(motorway|trunk|primary|secondary)(_link)?$/.test(h)) return 'major';
      if (/^tertiary(_link)?$/.test(h)) return 'medium';
      if (/^(unclassified|residential|living_street|road)$/.test(h)) return 'minor';
      if (h === 'service') return /^(driveway|parking_aisle|drive-through|emergency_access)$/.test(tags.service || '') ? null : 'service';
      if (/^(track|path|footway|bridleway|cycleway|steps)$/.test(h)) {
        // footways along roads and pedestrian crossings are clutter
        if (tags.footway === 'sidewalk' || tags.footway === 'crossing' || tags.cycleway === 'crossing') return null;
        return 'track';
      }
      return null;
    }
    const w = tags.waterway;
    if (w === 'river' || w === 'canal') return 'river';
    if (w === 'stream' || w === 'creek' || w === 'drain' || w === 'ditch') return 'stream';
    if (tags.natural === 'water' || tags.landuse === 'reservoir' || tags.landuse === 'basin' || tags.water) return 'water';
    return null;
  }

  // Web Mercator: degrees -> world pixels at zoom z (256px tiles)
  function project(lat, lng, z) {
    const scale = 256 * Math.pow(2, z);
    const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return [((lng + 180) / 360) * scale, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale];
  }

  // Ramer–Douglas–Peucker simplification (tolerance in px)
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const sq = tol * tol;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
      let max = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = pts[i];
        let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
        t = Math.max(0, Math.min(1, t));
        const ex = ax + t * dx - px, ey = ay + t * dy - py;
        const d = ex * ex + ey * ey;
        if (d > max) { max = d; idx = i; }
      }
      if (max > sq && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // Chaikin corner cutting: rounds corners while keeping the ends in place
  function chaikin(pts, iterations = 1, closed = false) {
    let p = pts;
    for (let k = 0; k < iterations; k++) {
      if (p.length < 3) return p;
      const out = closed ? [] : [p[0]];
      const n = p.length - (closed ? 0 : 1);
      for (let i = 0; i < n; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      if (!closed) out.push(p[p.length - 1]);
      p = out;
    }
    return p;
  }

  function buildQuery(b) {
    const bb = `${b.south},${b.west},${b.north},${b.east}`;
    return `[out:json][timeout:40];(` +
      `way["highway"](${bb});` +
      `way["waterway"~"^(river|canal|stream|creek|drain|ditch)$"](${bb});` +
      `way["natural"="water"](${bb});` +
      `way["landuse"~"^(reservoir|basin)$"](${bb});` +
      `relation["natural"="water"](${bb});` +
      `);out geom;`;
  }

  async function fetchOsm(bounds) {
    const body = 'data=' + encodeURIComponent(buildQuery(bounds));
    let lastErr;
    for (const url of OVERPASS) {
      try {
        const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
        if (!res.ok) throw new Error(`Map data server answered ${res.status}`);
        return await res.json();
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Map data unavailable');
  }

  // Turn Overpass elements into drawable shapes: { cls, rings: [[x,y],...], closed }
  function toShapes(data, bounds, size) {
    // choose a zoom so the box spans `size` px, then work in output pixels
    const z0 = 0;
    const [x0, y0] = project(bounds.north, bounds.west, z0);
    const [x1, y1] = project(bounds.south, bounds.east, z0);
    const kx = size / (x1 - x0), ky = size / (y1 - y0);
    const k = Math.min(kx, ky);
    const toPx = (lat, lon) => { const [x, y] = project(lat, lon, z0); return [(x - x0) * k, (y - y0) * k]; };

    const shapes = [];
    for (const el of data.elements || []) {
      const cls = classify(el.tags);
      if (!cls) continue;
      if (el.type === 'way' && el.geometry) {
        const pts = el.geometry.map((g) => toPx(g.lat, g.lon));
        const first = el.geometry[0], last = el.geometry[el.geometry.length - 1];
        const closed = el.geometry.length > 3 && first.lat === last.lat && first.lon === last.lon;
        shapes.push({ cls, pts, closed: cls === 'water' ? closed : false });
      } else if (el.type === 'relation' && el.members) {
        for (const m of el.members) {
          if (m.type !== 'way' || !m.geometry || m.role === 'inner') continue;
          const pts = m.geometry.map((g) => toPx(g.lat, g.lon));
          const f = m.geometry[0], l = m.geometry[m.geometry.length - 1];
          shapes.push({ cls: 'water', pts, closed: m.geometry.length > 3 && f.lat === l.lat && f.lon === l.lon });
        }
      }
    }
    return shapes;
  }

  function drawShapes(ctx, shapes, opts) {
    const size = opts.size;
    const scale = size / 1024;
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, size, size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const byClass = {};
    for (const s of shapes) (byClass[s.cls] = byClass[s.cls] || []).push(s);

    for (const cls of DRAW_ORDER) {
      if (cls === 'track' && !opts.tracks) continue;
      if (cls === 'stream' && !opts.streams) continue;
      const list = byClass[cls];
      if (!list) continue;
      const st = STYLE[cls];
      ctx.save();
      ctx.strokeStyle = opts.line;
      ctx.fillStyle = opts.line;
      ctx.globalAlpha = st.alpha ?? 1;
      ctx.lineWidth = (st.width || 1.5) * scale;
      ctx.setLineDash(st.dash ? st.dash.map((d) => d * scale) : []);
      for (const s of list) {
        if (MIN_LENGTH[cls] && pathLength(s.pts) < MIN_LENGTH[cls] * scale) continue;
        if (cls === 'water' && s.closed && polygonArea(s.pts) < MIN_WATER_AREA * scale * scale) continue;
        let pts = simplify(s.pts, 0.9 * scale);
        if (opts.smooth && cls !== 'water') pts = chaikin(pts, cls === 'major' || cls === 'river' ? 2 : 1, false);
        if (opts.smooth && cls === 'water' && s.closed) pts = chaikin(pts, 1, true);
        if (pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        if (cls === 'water') {
          if (s.closed) { ctx.closePath(); ctx.fill(); }
          else { ctx.lineWidth = 2 * scale; ctx.stroke(); ctx.lineWidth = (st.width || 1.5) * scale; }
        } else {
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    drawCredit(ctx, opts);
  }

  // OpenStreetMap licence credit: as small and faint as stays legible on a
  // phone (about 6pt when the map fills the screen width), bottom-right.
  function drawCredit(ctx, opts) {
    const scale = opts.size / 1024;
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = opts.line;
    ctx.font = `${Math.round(16 * scale)}px -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('© OpenStreetMap contributors', opts.size - 10 * scale, opts.size - 8 * scale);
    ctx.restore();
  }

  async function render(bounds, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const data = options.data || await fetchOsm(bounds);
    const shapes = toShapes(data, bounds, opts.size);
    if (!shapes.length) throw new Error('No roads or water found in this area. Zoom out a little.');
    const canvas = document.createElement('canvas');
    canvas.width = opts.size;
    canvas.height = opts.size;
    drawShapes(canvas.getContext('2d'), shapes, opts);
    return canvas;
  }

  // Square bounds (in degrees) centred on lat/lng, `metres` wide.
  function squareBounds(lat, lng, metres) {
    const dLat = metres / 2 / 111320;
    const dLng = metres / 2 / (111320 * Math.cos((lat * Math.PI) / 180));
    return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
  }

  // Square area (metres wide) that matches what's visible in a Leaflet map.
  function boundsFromLeaflet(map) {
    const c = map.getCenter();
    const metresPerPx = (156543.03392 * Math.cos((c.lat * Math.PI) / 180)) / Math.pow(2, map.getZoom());
    const size = map.getSize();
    return squareBounds(c.lat, c.lng, Math.min(size.x, size.y * 2) * metresPerPx);
  }

  const api = { render, boundsFromLeaflet, fetchOsm, toShapes, drawShapes, classify, simplify, chaikin, project, squareBounds, buildQuery, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AvenchaMapArt = api;
})(typeof window !== 'undefined' ? window : globalThis);
