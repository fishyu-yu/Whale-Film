import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));

test('development API proxy preserves browser-facing host for origin checks', async t => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(req.headers.origin === 'http://' + req.headers.host ? 200 : 403);
    res.end();
  });
  await listen(upstream);
  const previous = process.env.API_TARGET;
  process.env.API_TARGET = `http://127.0.0.1:${upstream.address().port}`;
  const {createFrontendServer} = await import('../frontend/serve.mjs');
  if (previous === undefined) delete process.env.API_TARGET; else process.env.API_TARGET = previous;
  const frontend = createFrontendServer();
  await listen(frontend);
  t.after(async () => { await close(frontend); await close(upstream); });
  const origin = `http://127.0.0.1:${frontend.address().port}`;
  const response = await fetch(origin + '/api/reading/works/vw-example/restore', {method:'POST', headers:{origin}});
  assert.equal(response.status, 200);
});
