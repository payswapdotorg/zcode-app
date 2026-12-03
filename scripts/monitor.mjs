// Continuous monitor: hits the local console API on a fixed interval so that
// sweeps, uptime history and downtime alert emails keep flowing even when no
// browser is open. It intentionally targets the LOCAL api (not production) so
// that detection keeps working even if the production site itself goes down -
// the "Web App" service card inside the sweep covers production reachability.
//
// Usage: bun scripts/monitor.mjs   (log output is redirected to monitor.log)
//
// Env overrides:
//   MONITOR_URL         - target endpoint (default http://localhost:3000/api/status)
//   MONITOR_INTERVAL_MS - poll interval (default 60000)

const ENDPOINT = process.env.MONITOR_URL || "http://localhost:3000/api/status";
const INTERVAL_MS = Number(process.env.MONITOR_INTERVAL_MS || 60000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function tick() {
  const started = Date.now();
  try {
    const res = await fetch(ENDPOINT, { signal: AbortSignal.timeout(30000) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    const counts = {};
    for (const s of data.services ?? []) counts[s.status] = (counts[s.status] || 0) + 1;
    const summary =
      Object.entries(counts)
        .map(([k, v]) => `${k}:${v}`)
        .join(" ") || "no-services";
    console.log(
      `${new Date().toISOString()} ok ${Date.now() - started}ms ${summary} newAlerts=${data.newAlerts ?? 0}`,
    );
  } catch (err) {
    console.error(`${new Date().toISOString()} FAIL ${err.message}`);
  }
}

console.log(`monitor started -> ${ENDPOINT} every ${INTERVAL_MS / 1000}s`);
while (true) {
  await tick();
  await sleep(INTERVAL_MS);
}
