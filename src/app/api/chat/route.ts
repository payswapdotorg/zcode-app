import { NextRequest, NextResponse } from "next/server";
import ZAI from "z-ai-web-dev-sdk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type ChatMessage = { role: "user" | "assistant"; content: string };

const MAX_MESSAGES = 16;
const MAX_CONTENT_LENGTH = 4000;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { messages?: ChatMessage[] };
    const messages = Array.isArray(body.messages) ? body.messages : [];

    const sanitized: ChatMessage[] = messages
      .filter(
        (m) =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim().length > 0,
      )
      .slice(-MAX_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT_LENGTH) }));

    if (sanitized.length === 0) {
      return NextResponse.json({ error: "At least one non-empty message is required" }, { status: 400 });
    }

    const zai = await ZAI.create();
    const completion = await zai.chat.completions.create({
      messages: [
        {
          role: "assistant",
          content:
            "You are the resident AI assistant of an Infrastructure Console that monitors a developer's cloud services (Upstash Redis, Cloudflare R2, LiveKit, Neon Postgres, Vercel, Composio, E2B, GitHub, Resend). Be concise, technically precise, and helpful. When asked about service status, remind the user to check the status cards on the dashboard.",
        },
        ...sanitized,
      ],
      thinking: { type: "disabled" },
    });

    const content = completion.choices[0]?.message?.content;
    if (!content || content.trim().length === 0) {
      return NextResponse.json({ error: "Empty response from model" }, { status: 502 });
    }

    return NextResponse.json({ content });
  } catch (error) {
    console.error("[/api/chat] error:", error);
    return NextResponse.json(
      { error: "Chat request failed", message: (error as Error).message },
      { status: 500 },
    );
  }
}
