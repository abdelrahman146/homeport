#!/usr/bin/env node
// Speaks just enough of the Language Server Protocol to see what Homeport tells it.
let all = Buffer.alloc(0); const docs = {};
const send = (m) => { const text = JSON.stringify({ jsonrpc: '2.0', ...m }); process.stdout.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`); };
process.stdin.on('end', () => process.exit(0)).on('data', (bytes) => {
  all = Buffer.concat([all, bytes]);
  for (;;) {
    const head = all.indexOf('\r\n\r\n'); if (head < 0) return;
    const end = head + 4 + Number(/Content-Length: (\d+)/.exec(all.subarray(0, head))[1]); if (all.length < end) return;
    const { id, method, params: p } = JSON.parse(all.subarray(head + 4, end)); all = all.subarray(end);
    const doc = p?.textDocument;
    if (method === 'initialize') send({ id, result: { capabilities: { diagnosticProvider: {} } } });
    else if (method === 'textDocument/didOpen') docs[doc.uri] = doc.text;
    else if (method === 'textDocument/didChange') docs[doc.uri] = p.contentChanges[0].text;
    else if (method === 'textDocument/didClose') delete docs[doc.uri];
    else if (method === 'textDocument/diagnostic') { if (docs[doc.uri].includes('FALL')) process.exit(3); send({ id, result: { items: [{ severity: 1, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: JSON.stringify({ asked: doc.uri, docs }) }] } }); }
    else if (method === 'shutdown') send({ id, result: null });
    else if (method === 'exit') process.exit(0);
    else if (id !== undefined) send({ id, error: { code: -32601, message: 'no' } });
  }
});
