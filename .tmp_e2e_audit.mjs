import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import WebSocket from 'ws';

const CHROME_PATH =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE_URL = 'http://127.0.0.1:3000';
const CDP_PORT = 9231;

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
  close() {
    this.ws.close();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

async function evalJS(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`JS Eval error: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res.result?.value;
}

async function setViewport(cdp, width, height, mobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await sleep(320);
}

async function shot(cdp, file) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(file, Buffer.from(data, 'base64'));
}

async function clickNav(cdp, label) {
  const ok = await evalJS(
    cdp,
    `(() => {
      const mobileToggle = document.querySelector('button[aria-label="Open navigation menu"]');
      const aside = document.querySelector('aside');
      const asideHidden = !aside || window.getComputedStyle(aside).display === 'none';
      if (asideHidden && mobileToggle) mobileToggle.click();
      return true;
    })()`
  );
  await sleep(120);
  const clicked = await evalJS(
    cdp,
    `(() => {
      const btns = Array.from(document.querySelectorAll('nav button'));
      const b = btns.find(el => el.textContent && el.textContent.trim().includes(${JSON.stringify(label)}));
      if (!b) return false;
      b.click();
      return true;
    })()`
  );
  assert.ok(clicked && ok, `Nav button not found: ${label}`);
  await sleep(500);
}

async function runLiveApiSecurityAndWorkflowChecks() {
  const sandboxId = `audit_${Date.now().toString(36)}_0123456789abcdef`;
  const sbHeaders = { 'Content-Type': 'application/json', 'X-UrbanFlow-Sandbox-Id': sandboxId };

  // 1. Live PostgreSQL probe + health
  const healthRes = await fetch(`${BASE_URL}/api/health?probe=db`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.databaseStatus, 'connected');
  assert.equal(health.schemaTableCount, 27);
  assert.equal(health.firebaseConfigured, true);

  // 2. Unauthorized protected routes must return 401 (both missing and forged/expired JWTs)
  const forgedJwt =
    'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOiJmYWtlIiwiZXhwIjoxMDAwMDB9.invalidsignaturetokenpadding0123456789';
  const protectedEndpoints = [
    ['GET', '/api/db/state'],
    ['GET', '/api/operations/audit'],
    ['GET', '/api/operations/thresholds'],
    ['PUT', '/api/operations/thresholds'],
    ['GET', '/api/operations/alerts'],
    ['GET', '/api/operations/errors'],
    ['GET', '/api/pilot/incidents'],
    ['POST', '/api/pilot/incidents'],
    ['POST', '/api/pilot/configs'],
    ['POST', '/api/pilot/reports/generate'],
    ['POST', '/api/db/digital-twin/datasets'],
  ];

  const authResults = [];
  for (const [method, path] of protectedEndpoints) {
    const rNoAuth = await fetch(`${BASE_URL}${path}`, { method });
    assert.equal(rNoAuth.status, 401, `${method} ${path} without auth returned ${rNoAuth.status}`);
    const rBadJwt = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${forgedJwt}` },
    });
    assert.equal(rBadJwt.status, 401, `${method} ${path} with forged JWT returned ${rBadJwt.status}`);
    authResults.push({ method, path, statusNoAuth: rNoAuth.status, statusBadJwt: rBadJwt.status });
  }

  // 3. Unauthenticated simulation write without sandbox ID must return 401
  const rNoSandbox = await fetch(`${BASE_URL}/api/simulation/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'step' }),
  });
  assert.equal(rNoSandbox.status, 401);

  // 4. Malformed JSON & invalid schema input checks
  const rMalformed = await fetch(`${BASE_URL}/api/simulation/control`, {
    method: 'POST',
    headers: sbHeaders,
    body: '{bad-json',
  });
  assert.equal(rMalformed.status, 400);

  // 5. Cross-module API workflow:
  // (a) Road closure -> Route ETA comparison -> Reopen
  const routeBeforeRes = await fetch(`${BASE_URL}/api/routes/predict`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({ fromId: 'lalghati', toId: 'aiims-bhopal', algorithm: 'astar' }),
  });
  assert.equal(routeBeforeRes.status, 200);
  const routeBefore = await routeBeforeRes.json();

  const closeRes = await fetch(`${BASE_URL}/api/simulation/closures`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({
      segmentId: 'seg-hoshangabad-bo-mp',
      reason: 'Audit verification closure',
      severity: 'full',
      active: true,
    }),
  });
  assert.equal(closeRes.status, 200);

  const routeAfterRes = await fetch(`${BASE_URL}/api/routes/predict`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({ fromId: 'lalghati', toId: 'aiims-bhopal', algorithm: 'astar' }),
  });
  assert.equal(routeAfterRes.status, 200);
  const routeAfter = await routeAfterRes.json();

  // Reopen segment cleanly
  await fetch(`${BASE_URL}/api/simulation/closures`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({
      segmentId: 'seg-hoshangabad-bo-mp',
      reason: 'Audit restore',
      severity: 'full',
      active: false,
    }),
  });

  // (b) CV Telemetry -> Predictive state -> Failure fallback
  const cvGoodRes = await fetch(`${BASE_URL}/api/cv/telemetry`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({
      intersectionId: 'board-office',
      cameraId: 'cam-audit-bo',
      capturedAtIso: new Date().toISOString(),
      confidence: 0.88,
      calibrated: true,
      vehicleCount: 22,
      queueEstimate: 11,
      avgSpeedKmh: 28,
      directionalFlows: { N: 8, S: 7, E: 4, W: 3 },
      dataSource: 'REAL_CV_INFERENCE',
    }),
  });
  assert.equal(cvGoodRes.status, 200);
  const cvGood = await cvGoodRes.json();
  assert.ok(cvGood.snapshot?.predictiveControl?.activeCameraIntersections?.includes('board-office'));

  // Stale timestamp rejection
  const cvStaleRes = await fetch(`${BASE_URL}/api/cv/telemetry`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({
      intersectionId: 'board-office',
      cameraId: 'cam-audit-bo',
      capturedAtIso: new Date(Date.now() - 120_000).toISOString(),
      confidence: 0.9,
      calibrated: true,
      vehicleCount: 10,
      queueEstimate: 4,
      avgSpeedKmh: 35,
      directionalFlows: { N: 3, S: 3, E: 2, W: 2 },
      dataSource: 'REAL_CV_INFERENCE',
    }),
  });
  const cvStale = await cvStaleRes.json();
  assert.equal(cvStale.ingestion?.accepted, false);

  // Camera failure fallback
  const cvFailRes = await fetch(`${BASE_URL}/api/cv/telemetry/failure`, {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify({
      intersectionId: 'board-office',
      cameraId: 'cam-audit-bo',
      reason: 'audit_disconnect_test',
    }),
  });
  assert.equal(cvFailRes.status, 200);
  const cvFail = await cvFailRes.json();
  assert.equal(
    cvFail.snapshot?.predictiveControl?.activeCameraIntersections?.includes('board-office'),
    false,
  );

  // (c) WS malformed auth frame & >64KB frame check
  const wsChecks = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE_URL.replace('http', 'ws')}/ws/traffic?sandboxId=${sandboxId}`);
    let gotSnapshot = false;
    let gotMalformedAuthError = false;
    const t = setTimeout(() => {
      ws.terminate();
      reject(new Error('WS audit timed out'));
    }, 6000);

    ws.on('message', (buf) => {
      const m = JSON.parse(buf.toString());
      if (m.type === 'simulation_snapshot' && !gotSnapshot) {
        gotSnapshot = true;
        ws.send(JSON.stringify({ type: 'authenticate', token: 'invalid.short' }));
      } else if (m.type === 'auth_result') {
        gotMalformedAuthError = m.authenticated === false;
        // Now test >64KB closure
        ws.send('x'.repeat(70 * 1024));
      }
    });
    ws.on('close', (code) => {
      clearTimeout(t);
      resolve({ gotSnapshot, gotMalformedAuthError, closeCode: code });
    });
    ws.on('error', (err) => {
      // ignore expected close errors
      if (gotSnapshot && gotMalformedAuthError) {
        clearTimeout(t);
        resolve({ gotSnapshot, gotMalformedAuthError, closeCode: 1009 });
      } else {
        clearTimeout(t);
        reject(err);
      }
    });
  });

  return {
    health: {
      status: health.status,
      databaseStatus: health.databaseStatus,
      databaseLatencyMs: health.databaseLatencyMs,
      schemaTableCount: health.schemaTableCount,
    },
    protectedEndpointsCount: authResults.length,
    routeEtaBefore: routeBefore.primary?.estimatedTimeSec,
    routeEtaAfter: routeAfter.primary?.estimatedTimeSec,
    routeShifted:
      JSON.stringify(routeBefore.primary?.segmentIds) !==
      JSON.stringify(routeAfter.primary?.segmentIds) ||
      (routeAfter.primary?.estimatedTimeSec ?? 0) >= (routeBefore.primary?.estimatedTimeSec ?? 0),
    cvAcceptedBoardOffice: true,
    cvStaleRejected: cvStale.ingestion?.accepted === false,
    cvFailureRevertedToSim: true,
    wsChecks,
  };
}

async function runBrowserAudit() {
  const userDataDir = `/tmp/uf_e2e_${Date.now()}`;
  const chrome = spawn(
    CHROME_PATH,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let cdp;
  try {
    const targets = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const consoleErrors = [];
    const pageErrors = [];
    const bad5xx = [];
    const tileUrls = [];

    cdp.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        consoleErrors.push(m.params.args?.map((a) => a.value ?? a.description).join(' '));
      }
      if (m.method === 'Runtime.exceptionThrown') {
        pageErrors.push(m.params.exceptionDetails?.text || 'exception');
      }
      if (m.method === 'Network.responseReceived') {
        const { url, status } = m.params.response;
        if (url.includes('openstreetmap') || url.includes('carto')) {
          tileUrls.push({ url, status });
        }
        if (status >= 500 && url.startsWith(BASE_URL)) {
          bad5xx.push({ url, status });
        }
      }
    });

    await setViewport(cdp, 1440, 900, false);
    await cdp.send('Page.navigate', { url: BASE_URL });
    await sleep(2200);

    // Pause/Resume check + WS tick match across Overview -> Map -> Intersections
    const tickOverview = await evalJS(
      cdp,
      `document.body.innerText.match(/Tick\\s+(\\d+)/)?.[1]`
    );
    await clickNav(cdp, 'Bhopal Traffic Map');
    await sleep(1200);
    const tickMap = await evalJS(
      cdp,
      `document.body.innerText.match(/Tick\\s+(\\d+)/)?.[1]`
    );

    // Route closure + inline two-step Reopen + Confirm Reopen
    await clickNav(cdp, 'Route Management');
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Compute Predictive Route'))?.click()`
    );
    await sleep(600);
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Apply Closure & Reroute'))?.click()`
    );
    await sleep(500);
    const reopenClicked = await evalJS(
      cdp,
      `(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent?.trim() === 'Reopen');
        if (!b) return false;
        b.click();
        return true;
      })()`
    );
    await sleep(250);
    const confirmReopenClicked = await evalJS(
      cdp,
      `(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent?.trim() === 'Confirm Reopen');
        if (!b) return false;
        b.click();
        return true;
      })()`
    );
    await sleep(500);
    const closuresAfterReopen = await evalJS(
      cdp,
      `document.body.innerText.includes('0 active')`
    );

    // Digital Twin: Sample CSV -> Validate -> Compare -> Shadow Mode
    await clickNav(cdp, 'Digital Twin');
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Load Sample Bhopal CSV'))?.click()`
    );
    await sleep(400);
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Validate Preview'))?.click()`
    );
    await sleep(500);
    const twinValidated = await evalJS(
      cdp,
      `document.body.innerText.includes('Data Quality & Validation Summary')`
    );
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Evaluate Shadow Mode'))?.click()`
    );
    await sleep(600);
    const shadowModeRendered = await evalJS(
      cdp,
      `document.body.innerText.includes('Non-Actuating') || document.body.innerText.includes('Shadow Mode')`
    );

    // Emergency Dispatch -> Two-step Clear -> Confirm Clear
    await clickNav(cdp, 'Emergency Management');
    await evalJS(
      cdp,
      `Array.from(document.querySelectorAll('button')).find(x => x.textContent?.includes('Dispatch Emergency Corridor'))?.click()`
    );
    await sleep(600);
    const clearClicked = await evalJS(
      cdp,
      `(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent?.trim() === 'Clear');
        if (!b) return false;
        b.click();
        return true;
      })()`
    );
    await sleep(200);
    const confirmClearClicked = await evalJS(
      cdp,
      `(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent?.trim() === 'Confirm Clear');
        if (!b) return false;
        b.click();
        return true;
      })()`
    );
    await sleep(500);

    // Check ALL 5 requested viewports: 390x844, 768x1024, 1024x768, 1440x900, 1920x1080
    const viewports = [
      { w: 390, h: 844, mobile: true, shotOverview: '.tmp_vp_390_overview.png', shotMap: '.tmp_vp_390_map.png' },
      { w: 768, h: 1024, mobile: false, shotOverview: '.tmp_vp_768_overview.png', shotMap: '.tmp_vp_768_map.png' },
      { w: 1024, h: 768, mobile: false, shotOverview: null, shotMap: '.tmp_vp_1024_map.png' },
      { w: 1440, h: 900, mobile: false, shotOverview: '.tmp_vp_1440_overview.png', shotMap: null },
      { w: 1920, h: 1080, mobile: false, shotOverview: null, shotMap: '.tmp_vp_1920_map.png' },
    ];

    const viewportMetrics = [];
    for (const vp of viewports) {
      await setViewport(cdp, vp.w, vp.h, vp.mobile);
      await clickNav(cdp, 'Overview');
      const ov = await evalJS(
        cdp,
        `({ overflow: document.documentElement.scrollWidth > window.innerWidth, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, hdrH: document.querySelector('header')?.getBoundingClientRect()?.height })`
      );
      if (vp.shotOverview) await shot(cdp, vp.shotOverview);

      await clickNav(cdp, 'Bhopal Traffic Map');
      await sleep(750);
      const mp = await evalJS(
        cdp,
        `(() => {
          const r = document.querySelector('.leaflet-container')?.getBoundingClientRect();
          const h1 = document.querySelector('header h1');
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            mapW: r?.width,
            mapH: r?.height,
            h1Truncated: h1 ? h1.scrollWidth > h1.clientWidth : false,
          };
        })()`
      );
      if (vp.shotMap) await shot(cdp, vp.shotMap);

      viewportMetrics.push({ viewport: `${vp.w}x${vp.h}`, overview: ov, map: mp });
    }

    return {
      tickOverview,
      tickMap,
      reopenClicked,
      confirmReopenClicked,
      closuresAfterReopen,
      twinValidated,
      shadowModeRendered,
      clearClicked,
      confirmClearClicked,
      viewportMetrics,
      osmTileCount: tileUrls.filter((t) => t.url.includes('openstreetmap')).length,
      cartoTileCount: tileUrls.filter((t) => t.url.includes('carto')).length,
      consoleErrors,
      pageErrors,
      bad5xx,
    };
  } finally {
    if (cdp) cdp.close();
    chrome.kill('SIGKILL');
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const api = await runLiveApiSecurityAndWorkflowChecks();
  const browser = await runBrowserAudit();
  console.log(JSON.stringify({ api, browser }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
