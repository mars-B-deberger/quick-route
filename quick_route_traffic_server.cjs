// Node.js 18+. Serve this file beside index.html on a server configured for Naver Maps Directions 5.
// Set NCP_MAPS_KEY_ID and NCP_MAPS_KEY in the hosting environment. Do not put values in source.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
function validPoint(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= 33 && p.lat <= 39 && p.lng >= 124 && p.lng <= 132;
}
function routeSummary(data) {
  const s = data?.route?.traoptimal?.[0]?.summary;
  return data?.code === 0 && s && Number.isFinite(s.distance) && Number.isFinite(s.duration) && s.distance >= 0 && s.duration > 0
    ? { distanceMeters: s.distance, durationMs: s.duration } : null;
}
async function getRoute(start, goal, includePath = false) {
  if (!validPoint(start) || !validPoint(goal) || !process.env.NCP_MAPS_KEY_ID || !process.env.NCP_MAPS_KEY) throw new Error('unavailable');
  const url = new URL('https://naveropenapi.apigw.ntruss.com/map-direction/v1/driving');
  url.searchParams.set('start', start.lng + ',' + start.lat);
  url.searchParams.set('goal', goal.lng + ',' + goal.lat);
  url.searchParams.set('option', 'traoptimal');
  const r = await fetch(url, { headers: { 'x-ncp-apigw-api-key-id': process.env.NCP_MAPS_KEY_ID,
    'x-ncp-apigw-api-key': process.env.NCP_MAPS_KEY }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('unavailable');
  const data = await r.json();
  const result = routeSummary(data);
  if (!result) throw new Error('unavailable');
  if (includePath) {
    const path = data.route.traoptimal[0].path;
    if (!Array.isArray(path) || path.length < 2 || !path.every(p => Array.isArray(p) && validPoint({ lng: p[0], lat: p[1] }))) throw new Error('unavailable');
    return { ...result, path };
  }
  return result;
}
const cache = new Map();
async function cachedRoute(start, goal) {
  if (start.lat === goal.lat && start.lng === goal.lng) return { durationMs: 0, distanceMeters: 0 };
  const key = JSON.stringify([start.lat, start.lng, goal.lat, goal.lng]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.result;
  const result = await getRoute(start, goal);
  if (cache.size >= 1000) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), result });
  return result;
}
async function getMatrix(points, routeFn = cachedRoute) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 9 || !points.every(validPoint)) throw new Error('invalid points');
  const matrix = points.map(() => points.map(() => ({ durationMs: 0, distanceMeters: 0 })));
  const legs = [];
  for (let i = 0; i < points.length; i++) for (let j = 1; j < points.length; j++) if (i !== j) legs.push([i,j]);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, legs.length) }, async () => {
    while (cursor < legs.length) { const [i,j] = legs[cursor++]; matrix[i][j] = await routeFn(points[i], points[j]); }
  }));
  return matrix;
}
const roadCache = new Map();
async function getRoad(points, routeFn = (a,b) => getRoute(a,b,true)) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 9 || !points.every(validPoint)) throw new Error('invalid points');
  const legs = new Array(points.length - 1);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, legs.length) }, async () => {
    while (cursor < legs.length) {
      const i = cursor++, a = points[i], b = points[i + 1];
      if (a.lat === b.lat && a.lng === b.lng) { legs[i] = { path: [], durationMs: 0, distanceMeters: 0 }; continue; }
      const key = JSON.stringify([a.lat,a.lng,b.lat,b.lng]), hit = roadCache.get(key);
      if (hit && Date.now() - hit.at < 120000) { legs[i] = hit.result; continue; }
      const result = await routeFn(a,b);
      if (!Array.isArray(result.path) || result.path.length < 2) throw new Error('path unavailable');
      if (roadCache.size >= 64) roadCache.delete(roadCache.keys().next().value);
      roadCache.set(key, { at: Date.now(), result });
      legs[i] = result;
    }
  }));
  return { legs };
}
function createServer() {
  return http.createServer(async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
    try {
      if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
        const html = await fs.readFile(path.join(__dirname, 'index.html'), 'utf8');
        return send(200, 'text/html; charset=utf-8', html.replace('</head>',
          '<meta name="quick-traffic-endpoint" content="/api/route"><meta name="quick-matrix-endpoint" content="/api/matrix"><meta name="quick-road-endpoint" content="/api/road"></head>'));
      }
      if (req.method !== 'POST' || !['/api/route','/api/matrix','/api/road'].includes(req.url)) return send(404,'text/plain','Not found');
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 4096) return send(413,'application/json','{}'); }
      let points;
      try { points = JSON.parse(body); } catch { return send(400,'application/json','{}'); }
      if (req.url === '/api/road') return send(200,'application/json',JSON.stringify(await getRoad(points)));
      const result = req.url === '/api/matrix' ? await getMatrix(points) : await cachedRoute(points.start, points.goal);
      return send(200,'application/json',JSON.stringify(result));
    } catch { return send(503,'application/json','{}'); }
  });
}
if (require.main === module) createServer().listen(Number(process.env.PORT) || 3000, '0.0.0.0');
module.exports = { validPoint, routeSummary, getRoute, getMatrix, getRoad, createServer };
