/* 前端 API 地址配置：同源部署（nginx 反代 /api）保持空字符串；
   跨域部署时在页面 <meta name="yingji-api-base" content="https://api.example.com">，
   或在引入本文件前设置 window.YINGJI_API_BASE。 */
(function () {
  const meta = document.querySelector('meta[name="yingji-api-base"]');
  const base = String(window.YINGJI_API_BASE || meta?.content || '').replace(/\/+$/, '');
  window.YINGJI_API_BASE = base;
  window.apiURL = path => /^https?:\/\//i.test(path) ? path : base + path;
  window.apiFetch = (path, init = {}) => fetch(window.apiURL(path), base ? { credentials: 'include', ...init } : init);
})();
