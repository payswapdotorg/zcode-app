import { NextResponse } from "next/server";
import { runAllChecks } from "@/lib/health-checks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const result = await runAllChecks();
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      { error: "Health check failed", message: (error as Error).message },
      { status: 500 },
    );
  }
}
