/* ============================================================
   全息舱 × 小智 · Service Worker（v2.1 PWA）
   - 预缓存应用外壳：页面 / 样式 / 脚本 / three.js / 15 个语音样音 / 图标 / 曲库清单 tracks.json
   - 同源 GET：缓存优先 + 后台更新（stale-while-revalidate）
   - 曲库 mp3（/tracks/*.mp3）：首次整首下载后缓存，支持 Range 分段请求（拖动进度条 / 离线播放）
   - 跨域请求（桥接 http://127.0.0.1:8766 的 /health、/tts、/local/*）直接放行，不缓存
   - 离线时导航请求回退到缓存的 index.html，可实现「添加到主屏幕」离线打开
   ============================================================ */
const CACHE = 'holo-cabin-v2.1.0';

const PRECACHE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './avatar3d.js',
  './vendor/three.min.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './tracks/tracks.json',
  './voices/manifest.json',
  './voices/xiaozhi.mp3',
  './voices/nuan.mp3',
  './voices/che.mp3',
  './voices/nuo.mp3',
  './voices/ye.mp3',
  './voices/ran.mp3',
  './voices/xiaoyi.mp3',
  './voices/xiaobei.mp3',
  './voices/xiaoni.mp3',
  './voices/xiaoman.mp3',
  './voices/chuange.mp3',
  './voices/yaomei.mp3',
  './voices/wanlung.mp3',
  './voices/xiaozhen.mp3',
  './voices/yunjhe.mp3',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 曲库 mp3：整首缓存 + 按 Range 切片返回（<audio> 会带 Range: bytes=0- 来请求） */
async function serveAudioTrack(req, url) {
  const cache = await caches.open(CACHE);
  let full = await cache.match(url);
  if (!full) {
    try {
      const res = await fetch(url);          // 不带 Range，取整首
      if (!res || !res.ok) return res;
      await cache.put(url, res.clone());
      full = res;
    } catch (err) {
      return fetch(req);
    }
  }
  const range = req.headers.get('range');
  if (!range) return full.clone();
  const buf = await full.clone().arrayBuffer();
  const total = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
  if (m && !m[1] && m[2]) { start = Math.max(0, total - parseInt(m[2], 10)); end = total - 1; }
  if (isNaN(start) || start < 0) start = 0;
  if (isNaN(end) || end >= total) end = total - 1;
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
  const chunk = buf.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
      'Content-Length': String(chunk.byteLength),
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;       // 桥接服务 /tts /health 不经过缓存
  if (url.pathname.endsWith('/sw.js')) return;

  if (/\/tracks\/.*\.mp3$/i.test(url.pathname)) {
    event.respondWith(serveAudioTrack(req, url));
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) {
      /* 后台静默更新，下次打开就是新版本 */
      event.waitUntil(
        fetch(req).then((res) => { if (res && res.ok) return cache.put(req, res.clone()); }).catch(() => {})
      );
      return hit;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      if (req.mode === 'navigate') {
        const fallback = await cache.match('./index.html');
        if (fallback) return fallback;
      }
      throw err;
    }
  })());
});
