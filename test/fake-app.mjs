// A small app for tests: node fake-app.mjs <port> [away]. With "away" it goes to the background, as finished apps do.
import { spawn } from 'node:child_process';
import http from 'node:http';
const [port, away] = process.argv.slice(2);
if (away) spawn(process.execPath, [import.meta.filename, port], { detached: true, stdio: 'ignore' }).unref();
else {
  const server = http.createServer((req, res) => {
    if (req.url === '/quit') { res.end('bye'); server.close(); server.closeAllConnections(); return; }
    if (req.url === '/broken') { res.writeHead(502); res.end('the own error of the app'); return; }
    if (req.url === '/live') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: first\n\n'); return; }
    const widget = { '/widget': JSON.stringify({ value: 1234, label: 'recipes', bars: [{ name: 'M', value: 3 }, { value: 5 }] }), '/lines': JSON.stringify({ lines: ['Soup', { text: 'Bread', detail: 'Tomorrow' }] }), '/wrong': '{ "bars": [{ "value": "many" }] }', '/endless': 'x'.repeat(100_000) }[req.url];
    if (widget) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(widget); return; }
    let size = 0;
    req.on('data', (d) => { size += d.length; });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ url: req.url, method: req.method, size, headers: req.headers, secret: process.env.LEAK ?? null })); });
  });
  server.on('upgrade', (req, socket) => { socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\nhello'); });
  server.listen(Number(port), '127.0.0.1');
}
