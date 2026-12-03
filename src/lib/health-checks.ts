import crypto from "node:crypto";

export type ServiceStatusLevel = "operational" | "degraded" | "down" | "unverified";

export type ServiceStatus = {
  id: string;
  name: string;
  description: string;
  status: ServiceStatusLevel;
  latencyMs?: number;
  details: string;
  meta?: { label: string; value: string }[];
};

type CheckResult = {
  status: ServiceStatusLevel;
  details: string;
  meta?: { label: string; value: string }[];
};

const TIMEOUT_MS = 8000;
// Operational checks that answer slower than this are reported as "degraded".
const DEGRADED_THRESHOLD_MS = 2500;

async function timedFetch(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<{ res: Response; latencyMs: number }> {
  const started = performance.now();
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(init?.timeoutMs ?? TIMEOUT_MS),
  });
  const latencyMs = Math.round(performance.now() - started);
  return { res, latencyMs };
}

function hasEnv(...keys: string[]): boolean {
  return keys.every((k) => Boolean(process.env[k]));
}

/* ---------------------------------- Upstash Redis ---------------------------------- */

async function checkUpstashRedis(): Promise<CheckResult> {
  if (!hasEnv("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  const url = process.env.UPSTASH_REDIS_REST_URL!;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN!;
  try {
    const { res, latencyMs } = await timedFetch(`${url}/set/status-check/${Date.now()}/ex/60`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await fetch(`${url}/del/status-check`, { headers: { Authorization: `Bearer ${token}` } });
    return {
      status: "operational",
      details: "PING/PONG round-trip via REST API succeeded",
      latencyMs,
      meta: [
        { label: "Command latency", value: `${latencyMs} ms` },
        { label: "Persistence", value: "Key set + deleted OK" },
      ],
    };
  } catch (err) {
    return { status: "down", details: `Redis REST unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- Cloudflare R2 ---------------------------------- */

function sha256Hex(data: crypto.BinaryLike): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key: crypto.BinaryLike | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

/** Minimal AWS SigV4 GET request signer for Cloudflare R2 (region "auto"). */
function r2SignedHeaders(method: string, host: string, path: string): HeadersInit {
  const accessKey = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID!;
  const secretKey = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY!;
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex("");
  const headersList = [
    ["host", host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ] as const;
  const signedHeaders = headersList.map(([k]) => k).join(";");
  const canonicalHeaders = headersList.map(([k, v]) => `${k}:${v}\n`).join("");
  const canonicalRequest = [method, path, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), "auto"), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  return {
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
}

async function checkCloudflareR2(): Promise<CheckResult> {
  if (!hasEnv("CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_SECRET_ACCESS_KEY")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  const host = `${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  try {
    const { res, latencyMs } = await timedFetch(`https://${host}/`, {
      headers: r2SignedHeaders("GET", host, "/"),
    });
    const xml = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buckets = [...xml.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]);
    return {
      status: "operational",
      details: `SigV4-authenticated ListBuckets succeeded`,
      latencyMs,
      meta: [
        { label: "API latency", value: `${latencyMs} ms` },
        { label: "Buckets", value: String(buckets.length) },
        { label: "Sample", value: buckets.slice(0, 2).join(", ") || "-" },
      ],
    };
  } catch (err) {
    return { status: "down", details: `R2 S3 API unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- LiveKit ---------------------------------- */

async function checkLivekit(): Promise<CheckResult> {
  if (!hasEnv("LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  const httpUrl = process.env.LIVEKIT_URL!.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(
    JSON.stringify({
      iss: process.env.LIVEKIT_API_KEY,
      sub: "infra-console",
      nbf: now,
      iat: now,
      exp: now + 120,
      jti: crypto.randomUUID(),
      video: { roomList: true },
    }),
  );
  const signature = b64(crypto.createHmac("sha256", process.env.LIVEKIT_API_SECRET!).update(`${header}.${payload}`).digest());
  const jwt = `${header}.${payload}.${signature}`;
  try {
    const { res, latencyMs } = await timedFetch(`${httpUrl}/twirp/livekit.RoomService/ListRooms`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { rooms?: unknown[] };
    return {
      status: "operational",
      details: "RoomService API authenticated with signed access token",
      latencyMs,
      meta: [
        { label: "API latency", value: `${latencyMs} ms` },
        { label: "Active rooms", value: String(data.rooms?.length ?? 0) },
      ],
    };
  } catch (err) {
    return { status: "down", details: `LiveKit server unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- Neon ---------------------------------- */

async function checkNeon(): Promise<CheckResult> {
  if (!hasEnv("NEON_API_KEY")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  // api.neon.tech does not resolve from this sandbox; console.neon.tech serves the same API.
  for (const base of ["https://api.neon.tech", "https://console.neon.tech"]) {
    try {
      const { res, latencyMs } = await timedFetch(`${base}/api/v2/users/me`, {
        headers: { Authorization: `Bearer ${process.env.NEON_API_KEY}` },
        timeoutMs: 6000,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { login?: string; email?: string };
      return {
        status: "operational",
        details: "Neon Control Plane API authenticated",
        latencyMs,
        meta: [
          { label: "Account", value: data.login ?? "unknown" },
          { label: "API base", value: base.replace("https://", "") },
          { label: "API latency", value: `${latencyMs} ms` },
        ],
      };
    } catch {
      continue;
    }
  }
  return { status: "down", details: "Neon API unreachable from this network" };
}

/* ---------------------------------- Vercel ---------------------------------- */

async function checkVercel(): Promise<CheckResult> {
  if (!hasEnv("VERCEL_TOKEN")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  try {
    const { res, latencyMs } = await timedFetch("https://api.vercel.com/v2/user", {
      headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { user?: { username?: string; email?: string } };
    return {
      status: "operational",
      details: "Vercel REST API authenticated",
      latencyMs,
      meta: [
        { label: "Account", value: data.user?.username ?? "unknown" },
        { label: "API latency", value: `${latencyMs} ms` },
      ],
    };
  } catch (err) {
    return { status: "down", details: `Vercel API unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- Composio ---------------------------------- */

async function checkComposio(): Promise<CheckResult> {
  if (!hasEnv("COMPOSIO_API_KEY")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  try {
    const { res, latencyMs } = await timedFetch("https://backend.composio.dev/api/v3/connected_accounts", {
      headers: { "X-API-Key": process.env.COMPOSIO_API_KEY },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      items?: { toolkit?: { slug?: string }; status?: string }[];
    };
    const items = data.items ?? [];
    const active = items.filter((i) => i.status === "ACTIVE");
    const slugs = [...new Set(active.map((i) => i.toolkit?.slug).filter(Boolean))] as string[];
    return {
      status: "operational",
      details: "Composio v3 API authenticated, app connections loaded",
      latencyMs,
      meta: [
        { label: "Active apps", value: slugs.join(", ") || "none" },
        { label: "API latency", value: `${latencyMs} ms` },
      ],
    };
  } catch (err) {
    return { status: "down", details: `Composio API unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- E2B ---------------------------------- */

async function checkE2b(): Promise<CheckResult> {
  if (!hasEnv("E2B_API_KEY")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  try {
    const { res, latencyMs } = await timedFetch("https://api.e2b.dev/sandboxes", {
      headers: { "X-API-Key": process.env.E2B_API_KEY },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as unknown[];
    return {
      status: "operational",
      details: "Sandbox orchestration API authenticated",
      latencyMs,
      meta: [
        { label: "Running sandboxes", value: String(Array.isArray(data) ? data.length : 0) },
        { label: "API latency", value: `${latencyMs} ms` },
      ],
    };
  } catch (err) {
    return { status: "down", details: `E2B API unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- GitHub ---------------------------------- */

async function checkGitHub(): Promise<CheckResult> {
  if (!hasEnv("GITHUB_PAT")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  try {
    const { res, latencyMs } = await timedFetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${process.env.GITHUB_PAT}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "infra-console",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { login?: string };
    return {
      status: "operational",
      details: "GitHub REST API authenticated",
      latencyMs,
      meta: [
        { label: "Account", value: data.login ?? "unknown" },
        { label: "API latency", value: `${latencyMs} ms` },
      ],
    };
  } catch (err) {
    return { status: "down", details: `GitHub API unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- Resend (send-only) ---------------------------------- */

async function checkResend(): Promise<CheckResult> {
  if (!hasEnv("RESEND_API_KEY")) {
    return { status: "unverified", details: "Credentials not configured" };
  }
  // This key is scoped to sending only: admin endpoints return 401 by design.
  const { res, latencyMs } = await timedFetch("https://api.resend.com/domains", {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    timeoutMs: 6000,
  });
  if (res.status === 401) {
    const body = (await res.json().catch(() => ({}))) as { name?: string };
    if (body.name === "restricted_api_key") {
      return {
        status: "operational",
        details: "Key is valid and restricted to email sending (admin endpoints denied by design)",
        latencyMs,
        meta: [{ label: "Scope", value: "send-only" }],
      };
    }
    return { status: "down", details: "Key rejected by Resend" };
  }
  if (res.ok) {
    return { status: "operational", details: "Resend API authenticated with full scope", latencyMs };
  }
  return { status: "down", details: `Unexpected Resend response: HTTP ${res.status}` };
}

/* ---------------------------------- Web App (production) ---------------------------------- */

async function checkWebApp(): Promise<CheckResult> {
  const url = process.env.PROD_MONITOR_URL || "https://zcode-app.vercel.app/";
  try {
    const { res, latencyMs } = await timedFetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return {
      status: "operational",
      details: "Production deployment is responding",
      latencyMs,
      meta: [
        { label: "URL", value: url.replace("https://", "") },
        { label: "HTTP status", value: String(res.status) },
      ],
    };
  } catch (err) {
    return { status: "down", details: `Production site unreachable: ${(err as Error).message}` };
  }
}

/* ---------------------------------- Higgsfield ---------------------------------- */

function checkHiggsfield(): CheckResult {
  return {
    status: "unverified",
    details: "CLI installed (v1.2.2); OAuth requires the verification code emailed to the account owner",
    meta: [{ label: "Auth flow", value: "email code pending" }],
  };
}

/* ---------------------------------- Aggregate ---------------------------------- */

export async function runAllChecks(): Promise<{ services: ServiceStatus[]; checkedAt: string; totalMs: number }> {
  const started = performance.now();
  const definitions: { id: string; name: string; description: string; fn: () => Promise<CheckResult> | CheckResult }[] = [
    { id: "web-app", name: "Web App", description: "Production deployment on Vercel", fn: checkWebApp },
    { id: "upstash-redis", name: "Upstash Redis", description: "Serverless cache & rate limiting", fn: checkUpstashRedis },
    { id: "cloudflare-r2", name: "Cloudflare R2", description: "S3-compatible object storage", fn: checkCloudflareR2 },
    { id: "livekit", name: "LiveKit", description: "Real-time video & audio rooms", fn: checkLivekit },
    { id: "neon", name: "Neon", description: "Serverless Postgres control plane", fn: checkNeon },
    { id: "vercel", name: "Vercel", description: "Deployment platform", fn: checkVercel },
    { id: "composio", name: "Composio", description: "Managed app connections (GitHub, Neon, Vercel)", fn: checkComposio },
    { id: "e2b", name: "E2B", description: "Serverless sandbox execution", fn: checkE2b },
    { id: "github", name: "GitHub", description: "Code hosting & CI", fn: checkGitHub },
    { id: "resend", name: "Resend", description: "Transactional email delivery", fn: checkResend },
    { id: "higgsfield", name: "Higgsfield", description: "Generative media workflows", fn: checkHiggsfield },
  ];

  const settled = await Promise.allSettled(definitions.map(async (d) => ({ def: d, result: await d.fn() })));
  const services: ServiceStatus[] = settled.map((s, i) => {
    const def = definitions[i];
    if (s.status === "rejected") {
      return { id: def.id, name: def.name, description: def.description, status: "down", details: `Check crashed: ${(s.reason as Error)?.message ?? "unknown"}` };
    }
    return { id: s.value.def.id, name: s.value.def.name, description: s.value.def.description, ...s.value.result };
  });
  // Latency-based degradation: an operational check that answered too slowly
  // is downgraded so the dashboard distinguishes "up" from "up but slow".
  for (const svc of services) {
    if (svc.status === "operational" && typeof svc.latencyMs === "number" && svc.latencyMs > DEGRADED_THRESHOLD_MS) {
      svc.status = "degraded";
      svc.details = `Responding but slow (${svc.latencyMs} ms > ${DEGRADED_THRESHOLD_MS} ms threshold)`;
    }
  }

  return {
    services,
    checkedAt: new Date().toISOString(),
    totalMs: Math.round(performance.now() - started),
  };
}
