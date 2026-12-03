import { NextResponse } from "next/server";
import { runAllChecks } from "@/lib/health-checks";
import { recordSweep, getSweeps, getAlerts, computeUptime } from "@/lib/history";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const result = await runAllChecks();

    // Persist sweep to Redis, fire downtime alerts, load history (all best-effort)
    const alerts = await recordSweep(result.services, result.checkedAt, result.totalMs);
    const sweeps = await getSweeps(20);
    const recentAlerts = await getAlerts(10);
    const uptime = computeUptime(sweeps, result.services.map((s) => s.id));

    return NextResponse.json(
      { ...result, uptime, alerts: recentAlerts, newAlerts: alerts.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: "Health check failed", message: (error as Error).message },
      { status: 500 },
    );
  }
}
