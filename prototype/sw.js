/* ============================================================
   全息舱 × 小智 · Service Worker（v1.9 PWA）
   - 预缓存应用外壳：页面 / 样式 / 脚本 / three.js / 15 个语音样音 / 图标
   - 同源 GET：缓存优先 + 后台更新（stale-while-revalidate）
   - 跨域请求（桥接 http://127.0.0.1:8766 的 /health、/tts）直接放行，不缓存
   - 离线时导航请求回退到缓存的 index.html，可实现「添加到主屏幕」离线打开
   ============================================================ */
const CACHE = 'holo-cabin-v1.9.0';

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
  './voices/chuange.mp3',
  './voices/yaomei.mp3',
  './voices/xiaoman.mp3',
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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;       // 桥接服务 /tts /health 不经过缓存
  if (url.pathname.endsWith('/sw.js')) return;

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
