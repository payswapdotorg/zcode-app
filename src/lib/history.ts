import type { ServiceStatus, ServiceStatusLevel } from "./health-checks";

/* ------------------------- Upstash Redis REST helper ------------------------- */

export type SweepRecord = {
  at: string;
  totalMs?: number;
  services: { id: string; status: ServiceStatusLevel; latencyMs?: number | null }[];
};

export type AlertRecord = {
  service: string;
  serviceName: string;
  previous: ServiceStatusLevel;
  current: ServiceStatusLevel;
  at: string;
  emailed: boolean;
};

export type UptimeSummary = { pct: number; recent: ServiceStatusLevel[] };

const SWEEPS_KEY = "infra:sweeps";
const LAST_STATUS_KEY = "infra:last-status";
const ALERTS_KEY = "infra:alerts";
const MAX_SWEEPS = 50;
const MAX_ALERTS = 20;
const ALERT_COOLDOWN_SECONDS = 900; // 15 min per service

function redisConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

async function redisCmd(...args: (string | number)[]): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL!;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN!;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args.map(String)),
    signal: AbortSignal.timeout(6000),
  });
  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) throw new Error(`Redis REST error: ${data.error}`);
  return data.result;
}

async function safeRedis<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.error("[history] redis error:", (err as Error).message);
    return fallback;
  }
}

/* ------------------------------- Sweep storage ------------------------------- */

export async function recordSweep(
  services: ServiceStatus[],
  checkedAt: string,
  totalMs: number,
): Promise<AlertRecord[]> {
  if (!redisConfigured()) return [];

  const sweep: SweepRecord = {
    at: checkedAt,
    totalMs,
    services: services.map((s) => ({ id: s.id, status: s.status, latencyMs: s.latencyMs ?? null })),
  };

  return safeRedis(
    async () => {
      // Store the sweep (newest first), trim window
      await redisCmd("LPUSH", SWEEPS_KEY, JSON.stringify(sweep));
      await redisCmd("LTRIM", SWEEPS_KEY, 0, MAX_SWEEPS - 1);

      // Load previous statuses (Upstash REST returns HGETALL as a flat array)
      const prevArr = (await redisCmd("HGETALL", LAST_STATUS_KEY)) as string[] | null;
      const prev: Record<string, string> = {};
      if (Array.isArray(prevArr)) {
        for (let i = 0; i + 1 < prevArr.length; i += 2) {
          prev[prevArr[i]] = prevArr[i + 1];
        }
      }

      // Detect operational -> down transitions
      const alerts: AlertRecord[] = [];
      for (const svc of services) {
        const before = prev[svc.id];
        if (before && before !== "down" && svc.status === "down") {
          // Cooldown check: SET NX EX returns "OK" only when the key was absent
          const acquired = await redisCmd("SET", `infra:alert-cd:${svc.id}`, "1", "NX", "EX", ALERT_COOLDOWN_SECONDS);
          const shouldEmail = acquired === "OK";
          const alert: AlertRecord = {
            service: svc.id,
            serviceName: svc.name,
            previous: before as ServiceStatusLevel,
            current: svc.status,
            at: new Date().toISOString(),
            emailed: false,
          };
          if (shouldEmail) {
            alert.emailed = await sendDownAlert(alert, svc);
          }
          alerts.push(alert);
        }
      }

      if (alerts.length > 0) {
        for (const alert of alerts) {
          await redisCmd("LPUSH", ALERTS_KEY, JSON.stringify(alert));
        }
        await redisCmd("LTRIM", ALERTS_KEY, 0, MAX_ALERTS - 1);
      }

      // Persist current statuses (multi-field HSET)
      const flat: string[] = [];
      for (const svc of services) {
        flat.push(svc.id, svc.status);
      }
      await redisCmd("HSET", LAST_STATUS_KEY, ...flat);

      return alerts;
    },
    [],
  );
}

export async function getSweeps(count = 20): Promise<SweepRecord[]> {
  if (!redisConfigured()) return [];
  return safeRedis(async () => {
    const raw = (await redisCmd("LRANGE", SWEEPS_KEY, 0, count - 1)) as string[] | null;
    if (!raw) return [];
    return raw
      .map((r) => {
        try {
          return JSON.parse(r) as SweepRecord;
        } catch {
          return null;
        }
      })
      .filter((s): s is SweepRecord => s !== null);
  }, []);
}

export async function getAlerts(count = 10): Promise<AlertRecord[]> {
  if (!redisConfigured()) return [];
  return safeRedis(async () => {
    const raw = (await redisCmd("LRANGE", ALERTS_KEY, 0, count - 1)) as string[] | null;
    if (!raw) return [];
    return raw
      .map((r) => {
        try {
          return JSON.parse(r) as AlertRecord;
        } catch {
          return null;
        }
      })
      .filter((a): a is AlertRecord => a !== null);
  }, []);
}

export function computeUptime(sweeps: SweepRecord[], serviceIds: string[]): Record<string, UptimeSummary> {
  const result: Record<string, UptimeSummary> = {};
  for (const id of serviceIds) {
    // sweeps are newest-first
    const recent = sweeps.map((s) => s.services.find((x) => x.id === id)?.status ?? "unverified");
    const counted = recent.filter((s) => s !== "unverified");
    const operational = counted.filter((s) => s === "operational").length;
    result[id] = {
      pct: counted.length === 0 ? 100 : Math.round((operational / counted.length) * 100),
      recent: recent.slice(0, 20).reverse(), // oldest -> newest for display
    };
  }
  return result;
}

/* ------------------------------- Alert delivery ------------------------------- */

async function sendDownAlert(alert: AlertRecord, svc: ServiceStatus): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;
  const to = process.env.ALERT_EMAIL || "ekontetevi@gmail.com";
  const from = process.env.ALERT_FROM || "onboarding@resend.dev";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `[ALERT] ${svc.name} is DOWN - Infrastructure Console`,
        text: [
          `Service:    ${svc.name} (${svc.id})`,
          `Transition: ${alert.previous} -> ${alert.current}`,
          `Details:    ${svc.details}`,
          `Detected:   ${alert.at}`,
          "",
          "Alerts are de-duplicated per service (15 minute cooldown).",
          "Run a refresh on the Infrastructure Console to re-check.",
        ].join("\n"),
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (err) {
    console.error("[history] alert email failed:", (err as Error).message);
    return false;
  }
}
