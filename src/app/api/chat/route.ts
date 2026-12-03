import { NextRequest, NextResponse } from "next/server";
import ZAI from "z-ai-web-dev-sdk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type ChatMessage = { role: "user" | "assistant"; content: string };

const MAX_MESSAGES = 16;
const MAX_CONTENT_LENGTH = 4000;

const SYSTEM_PROMPT =
  "You are the resident AI assistant of an Infrastructure Console that monitors a developer's cloud services (the production Web App on Vercel, Upstash Redis, Cloudflare R2, LiveKit, Neon Postgres, Vercel, Composio, E2B, GitHub, Resend). Be concise, technically precise, and helpful. When asked about service status, remind the user to check the status cards on the dashboard.";

/**
 * Provider resolution:
 * - External hosts (ZAI_CONFIG_JSON present): the Z.ai SDK points at
 *   internal-api.z.ai which is only reachable inside Z.ai infrastructure,
 *   so use OpenRouter (OPENROUTER_API_KEY) instead.
 * - Z.ai sandbox: use the SDK directly (reads /etc/.z-ai-config).
 */
async function completeChat(
  messages: ChatMessage[],
): Promise<{ content: string; provider: string }> {
  const onExternalHost = Boolean(process.env.ZAI_CONFIG_JSON);
  const openRouterKey = process.env.OPENROUTER_API_KEY;

  if (onExternalHost && openRouterKey) {
    const content = await openRouterChat(messages, openRouterKey);
    return { content, provider: "OpenRouter" };
  }

  const zai = await createZai();
  const completion = await zai.chat.completions.create({
    messages: [{ role: "assistant", content: SYSTEM_PROMPT }, ...messages],
    thinking: { type: "disabled" },
  });
  const content = completion.choices[0]?.message?.content ?? "";
  if (!content.trim()) throw new Error("Empty response from model");
  return { content, provider: "GLM" };
}

async function createZai(): Promise<InstanceType<typeof ZAI>> {
  const encoded = process.env.ZAI_CONFIG_JSON;
  if (encoded) {
    try {
      const json = Buffer.from(encoded, "base64").toString("utf-8");
      return new ZAI(JSON.parse(json));
    } catch (err) {
      console.error("[/api/chat] invalid ZAI_CONFIG_JSON:", (err as Error).message);
    }
  }
  return ZAI.create();
}

async function openRouterChat(messages: ChatMessage[], apiKey: string): Promise<string> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENROUTER_MODEL || "openrouter/free",
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message ?? `OpenRouter HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  if (!content.trim()) throw new Error("Empty response from OpenRouter");
  return content;
}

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

    const { content, provider } = await completeChat(sanitized);
    return NextResponse.json({ content, provider });
  } catch (error) {
    console.error("[/api/chat] error:", error);
    return NextResponse.json(
      { error: "Chat request failed", message: (error as Error).message },
      { status: 500 },
    );
  }
}
