'use strict';

// Worker thread for server/background-reports.js. It answers report requests with the same route code as the server,
// on its own read-only connection, so a slow report never holds up the thread that serves pages, prices and picks.
const {parentPort, workerData} = require('node:worker_threads');
const {DatabaseSync} = require('node:sqlite');
const {createHandler} = require('./index');
const {clearReadCache} = require('./read-cache');

const db = new DatabaseSync(workerData.file, {readOnly: true});
db.exec('PRAGMA busy_timeout = 5000; PRAGMA cache_size = -64000; PRAGMA temp_store = MEMORY; PRAGMA query_only = ON;');
const handle = createHandler({db});

parentPort.on('message', async ({id, url, reread}) => {
  // PRAGMA data_version moves when the server commits, so read-cache.js already rebuilds after a write. A report that
  // also reads a file needs the cache cleared.
  if (reread) clearReadCache(db);
  const reply = {id, status: 500, headers: {}, body: ''};
  await handle({method: 'GET', url, headers: {host: 'localhost'}}, {
    writeHead(status, headers) { reply.status = status; reply.headers = headers; },
    end(body) { reply.body = body ? body.toString() : ''; },
  });
  parentPort.postMessage(reply);
});
