// GPX import and export
const x = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

// points: [[lat, lon, ele?, timeMs?], ...]
export function toGPX(name, points) {
  const pts = points.map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}">${p[2] != null ? `<ele>${p[2].toFixed(1)}</ele>` : ''}${p[3] ? `<time>${new Date(p[3]).toISOString()}</time>` : ''}</trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Trails" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${x(name)}</name><trkseg>
${pts}
</trkseg></trk>
</gpx>`;
}

// -> { name, lines: [[[lat,lon],...]] }
export function parseGPX(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('That file isn’t valid GPX.');
  const name = doc.querySelector('trk > name, rte > name, metadata > name')?.textContent?.trim() || 'Imported route';
  const lines = [];
  for (const seg of doc.querySelectorAll('trkseg, rte')) {
    const pts = [...seg.querySelectorAll('trkpt, rtept')].map(p => [+p.getAttribute('lat'), +p.getAttribute('lon')]).filter(p => isFinite(p[0]) && isFinite(p[1]));
    if (pts.length > 1) lines.push(pts);
  }
  if (!lines.length) throw new Error('No track found in that GPX file.');
  return { name, lines };
}

export function download(name, text, type = 'application/gpx+xml') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
