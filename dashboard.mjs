import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const statuses = new Set(['queued', 'starting', 'running', 'waiting', 'completed', 'failed', 'uncertain']);
const memory = value => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
const label = text => typeof text === 'string' ? text.slice(0, 240) : '';

// The browser never receives task bodies, results, messages, handles or logs.
function publicSnapshot(snapshot) {
  return {
    availableMiB: memory(snapshot.availableMiB),
    totalMiB: memory(snapshot.totalMiB),
    limit: [0, 1, 2].includes(snapshot.limit) ? snapshot.limit : 0,
    reason: label(snapshot.reason),
    tasks: snapshot.tasks.map(({ title, status }) => ({
      title: label(title),
      status: statuses.has(status) ? status : 'uncertain',
    })),
    finished: snapshot.finished === true,
  };
}

/** Serve a private, read-only view for the lifetime of this run. */
export async function startDashboard(getSnapshot) {
  const path = '/' + randomBytes(24).toString('base64url') + '/';
  const nonce = randomBytes(16).toString('base64');
  const policy = [
    "default-src 'none'", "connect-src 'self'", "frame-ancestors 'none'",
    "form-action 'none'", "base-uri 'none'", "script-src 'nonce-" + nonce + "'",
    "style-src 'nonce-" + nonce + "'",
  ].join('; ');
  let host;
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', policy);
    if (req.headers.host !== host || (req.url !== path && req.url !== path + 'state')) {
      return res.writeHead(404).end();
    }
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
    if (req.url === path) {
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(nonce));
    }
    try {
      const body = JSON.stringify(publicSnapshot(await getSnapshot()));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(body);
    } catch {
      res.writeHead(503).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  host = '127.0.0.1:' + server.address().port;
  let closing;
  return {
    url: 'http://' + host + path,
    close() {
      return closing ??= new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

function page(nonce) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Worker queue · Orchestration</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--paper:#f7f9fa;--ink:#122734;--sub:#506470;--rule:#d8e1e5;--panel:#fff;--accent:#006d64;--warm:#905411;--error:#b02c36;--blue:#285ab4}
@media(prefers-color-scheme:dark){
  :root{--paper:#10171d;--ink:#e7f1f5;--sub:#a1b4bf;--rule:#2c3a44;--panel:#162129;--accent:#67dac3;--warm:#f7c174;--error:#ff9299;--blue:#90b5ff}
}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.5 "Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;width:min(820px,92%);padding:clamp(20px,6vh,72px) 0}
header,footer,.line,.pill,li,header strong{display:flex;align-items:center;gap:10px}
header,footer,.line,li{justify-content:space-between;flex-wrap:wrap}
header strong{font-size:18px;letter-spacing:-.4px}
svg{color:var(--accent)}
h1,h2,p,ol{margin:0}
h1{font-size:clamp(25px,4vw,34px);line-height:1.2;font-weight:600;letter-spacing:-.8px}
h2{font-size:16px;font-weight:600}
.panel{background:var(--panel);border:1px solid var(--rule);border-radius:18px;margin:24px 0 14px;overflow:hidden}
.summary{display:grid;grid-template-columns:1fr minmax(180px,32%);align-items:center;gap:24px;padding:clamp(18px,4vw,32px)}
.sub,footer,.line{font-size:13px;color:var(--sub)}
#reason{margin-top:8px;overflow-wrap:anywhere}
.ram{font-size:13px;color:var(--sub)}
#available{font-size:20px;font-weight:600;color:var(--ink);letter-spacing:-.4px}
progress{appearance:none;display:block;width:100%;height:6px;border:none;background:var(--rule);border-radius:4px;overflow:hidden;margin:10px 0 7px;accent-color:var(--accent)}
progress::-webkit-progress-bar{background:var(--rule)}
progress::-webkit-progress-value{background:var(--accent)}
progress::-moz-progress-bar{background:var(--accent)}
.line{border-block:1px solid var(--rule);background:color-mix(in srgb,var(--rule) 17%,var(--panel));padding:12px clamp(18px,4vw,32px)}
h2{color:var(--ink)}
ol{padding:0 clamp(18px,4vw,32px);list-style:none;counter-reset:task}
li{padding:16px 0;counter-increment:task;flex-wrap:nowrap}
li+li{border-top:1px solid var(--rule)}
li::before{content:counter(task,decimal-leading-zero);font:12px ui-monospace,monospace;color:var(--sub);margin-right:6px}
.name{flex:1;min-width:0;overflow-wrap:anywhere;unicode-bidi:plaintext}
.pill{color:var(--sub);font-size:12px;font-weight:600;gap:7px;padding:4px 10px;background:color-mix(in srgb,currentColor 8%,transparent);border-radius:20px;white-space:nowrap}
.pill::before{content:"";height:7px;width:7px;background:currentColor;border-radius:50%}
.running,.starting{color:var(--blue)}
.completed,.live{color:var(--accent)}
.waiting,.uncertain{color:var(--warm)}
.failed{color:var(--error)}
.queued::before{background:transparent;box-shadow:inset 0 0 0 1px currentColor}
footer{padding:0 4px}
@media(max-width:570px){.summary{grid-template-columns:1fr;gap:16px}li::before{display:none}.pill{font-size:12px;padding:4px 8px}}
</style>
</head>
<body>
<main>
  <header>
    <strong>
      <svg width="30" height="30" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
        <path d="M1 23c6 0 10-3 14-10 3-5 6-8 12-9-5 6-5 11-1 16a18 18 0 0 0-12 0C8 23 5 24 1 23Z"/>
        <path d="M1 26c10 1 16-10 30-1-12-3-16 8-30 1Z"/>
      </svg> Orchestration
    </strong>
    <span id="connection" class="pill" role="status">Connecting</span>
  </header>
  <section class="panel" aria-label="Worker queue">
    <div class="summary">
      <div>
        <h1 id="headline">Worker queue</h1>
        <p id="reason" class="sub"></p>
      </div>
      <div class="ram">
        <div><span id="available">—</span> available</div>
        <progress id="memory" max="1" value="0" aria-label="Available physical memory"></progress>
        <div id="total">Checking memory</div>
      </div>
    </div>
    <div class="line"><h2>Tasks</h2><span id="counts">Waiting for status</span></div>
    <ol id="tasks"></ol>
  </section>
  <footer><span>Local · Read-only</span><span id="updated"></span></footer>
</main>
<script nonce="${nonce}">(${monitor.toString()})();</script>
</body>
</html>`;
}

// Runs only in the browser. No open tab means no polling or rendering work.
function monitor() {
  const el = id => document.getElementById(id);
  const units = value => (value / 1024).toFixed(2) + ' GiB';
  const labels = {
    queued: 'Queued', starting: 'Starting', running: 'Running', waiting: 'Needs input',
    completed: 'Completed', failed: 'Failed', uncertain: 'Uncertain',
  };
  const setConnection = (text, state) => {
    el('connection').textContent = text;
    el('connection').className = 'pill ' + state;
  };
  let previousTasks;
  function display({ availableMiB, totalMiB, limit, reason, tasks, finished }) {
    const count = status => tasks.filter(t => t.status === status).length;
    const active = count('starting') + count('running');
    const done = count('completed') + count('failed');
    el('headline').textContent = finished ? 'Run finished'
      : count('waiting') ? 'Input needed in Codex'
      : active ? active + (active === 1 ? ' active worker' : ' active workers')
      : count('uncertain') ? 'Worker status uncertain'
      : limit === 0 ? 'Waiting for memory' : 'Worker queue';
    el('reason').textContent = reason;
    el('counts').textContent = done + ' of ' + tasks.length + ' finished · ' + count('queued') + ' queued';
    el('available').textContent = availableMiB === null ? '—' : units(availableMiB);
    el('total').textContent = totalMiB ? units(totalMiB) + ' total RAM' : 'Memory unavailable';
    el('memory').value = totalMiB && availableMiB !== null ? availableMiB / totalMiB : 0;
    const key = JSON.stringify(tasks);
    if (key !== previousTasks) {
      const rows = document.createDocumentFragment();
      for (const { title, status } of tasks) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = title || 'Untitled task';
        const badge = document.createElement('span');
        badge.className = 'pill ' + status;
        badge.textContent = labels[status];
        item.append(name, badge);
        rows.append(item);
      }
      el('tasks').replaceChildren(rows);
      previousTasks = key;
    }
    el('updated').textContent = 'Last update ' + new Date().toLocaleTimeString();
    setConnection(finished ? 'Finished' : 'Live', finished ? '' : 'live');
  }

  let timer, busy = false, done = false, delay = 3000;
  async function refresh() {
    clearTimeout(timer);
    if (document.hidden || busy || done) return;
    busy = true;
    try {
      const response = await fetch('state', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error();
      const snapshot = await response.json();
      display(snapshot);
      done = snapshot.finished;
      delay = 3000;
    } catch {
      setConnection('Disconnected', 'uncertain');
      delay = Math.min(delay * 2, 30000);
    } finally {
      busy = false;
      if (!done && !document.hidden) timer = setTimeout(refresh, delay);
    }
  }
  document.addEventListener('visibilitychange', refresh);
  refresh();
}
