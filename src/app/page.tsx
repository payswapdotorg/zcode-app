"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Bot,
  Database,
  ExternalLink,
  Github,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Mail,
  PlugZap,
  RefreshCw,
  Send,
  Terminal,
  Triangle,
  User,
  Video,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { AlertTriangle, BellRing } from "lucide-react";
import { cn } from "@/lib/utils";

type ServiceStatusLevel = "operational" | "degraded" | "down" | "unverified";

type ServiceStatus = {
  id: string;
  name: string;
  description: string;
  status: ServiceStatusLevel;
  latencyMs?: number;
  details: string;
  meta?: { label: string; value: string }[];
};

type AlertRecord = {
  service: string;
  serviceName: string;
  previous: ServiceStatusLevel;
  current: ServiceStatusLevel;
  at: string;
  emailed: boolean;
};

type UptimeSummary = { pct: number; recent: ServiceStatusLevel[] };

type StatusResponse = {
  services: ServiceStatus[];
  checkedAt: string;
  totalMs: number;
  uptime?: Record<string, UptimeSummary>;
  alerts?: AlertRecord[];
  newAlerts?: number;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

const SERVICE_ICONS: Record<string, LucideIcon> = {
  "web-app": Globe,
  "upstash-redis": Database,
  "cloudflare-r2": HardDrive,
  livekit: Video,
  neon: Layers,
  vercel: Triangle,
  composio: PlugZap,
  e2b: Terminal,
  github: Github,
  resend: Mail,
  higgsfield: ImageIcon,
};

const STATUS_CONFIG: Record<
  ServiceStatusLevel,
  { label: string; dot: string; badgeClass: string; ring: string; bar: string }
> = {
  operational: {
    label: "Operational",
    dot: "bg-emerald-500",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    ring: "hover:border-emerald-300",
    bar: "bg-emerald-500/80",
  },
  degraded: {
    label: "Degraded",
    dot: "bg-amber-500",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    ring: "hover:border-amber-300",
    bar: "bg-amber-500/80",
  },
  down: {
    label: "Down",
    dot: "bg-rose-500",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
    ring: "hover:border-rose-300",
    bar: "bg-rose-500/80",
  },
  unverified: {
    label: "Unverified",
    dot: "bg-zinc-400",
    badgeClass: "bg-zinc-100 text-zinc-600 border-zinc-200",
    ring: "hover:border-zinc-300",
    bar: "bg-zinc-300",
  },
};

const DOT_COLORS: Record<ServiceStatusLevel, string> = {
  operational: "bg-emerald-500/80",
  degraded: "bg-amber-500/80",
  down: "bg-rose-500/90",
  unverified: "bg-zinc-300",
};

const REFRESH_INTERVAL_MS = 30_000;

export default function Home() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content:
        "Hi! I'm the console assistant. Ask me anything about your provisioned services, or how to use them in your next build.",
    },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatProvider, setChatProvider] = useState("GLM");
  const chatScrollRef = useRef<HTMLDivElement>(null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `HTTP ${res.status}`);
      }
      setStatus((await res.json()) as StatusResponse);
    } catch (err) {
      setError((err as Error).message || "Failed to load service status");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(fetchStatus, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchStatus]);

  useEffect(() => {
    chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, chatLoading]);

  const sendChat = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || chatLoading) return;
      const nextMessages: ChatMessage[] = [...messages, { role: "user", content: trimmed }];
      setMessages(nextMessages);
      setChatInput("");
      setChatError(null);
      setChatLoading(true);
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: nextMessages.filter((m) => m.role !== "assistant" || m.content.length < 4000) }),
        });
        const data = (await res.json()) as { content?: string; provider?: string; error?: string; message?: string };
        if (!res.ok) throw new Error(data.message ?? data.error ?? `HTTP ${res.status}`);
        if (data.provider) setChatProvider(data.provider);
        setMessages((prev) => [...prev, { role: "assistant", content: data.content ?? "" }]);
      } catch (err) {
        setChatError((err as Error).message || "Chat failed");
        setMessages(nextMessages); // keep user message visible on failure
      } finally {
        setChatLoading(false);
      }
    },
    [messages, chatLoading],
  );

  const services = status?.services ?? [];
  const operational = services.filter((s) => s.status === "operational").length;
  const down = services.filter((s) => s.status === "down").length;
  const unverified = services.filter((s) => s.status === "unverified").length;
  const degraded = services.filter((s) => s.status === "degraded").length;

  const overall =
    down > 0
      ? { label: `${down} service${down > 1 ? "s" : ""} down`, cls: "border-rose-200 bg-rose-50 text-rose-700", dot: "bg-rose-500" }
      : operational === services.length && services.length > 0
        ? { label: "All systems operational", cls: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" }
        : { label: `Partial - ${unverified} unverified`, cls: "border-amber-200 bg-amber-50 text-amber-700", dot: "bg-amber-500" };

  const counts: { label: string; value: number; cls: string }[] = [
    { label: "Operational", value: operational, cls: "text-emerald-600" },
    { label: "Degraded", value: degraded, cls: "text-amber-600" },
    { label: "Down", value: down, cls: "text-rose-600" },
    { label: "Unverified", value: unverified, cls: "text-zinc-500" },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-zinc-50">
      {/* Header */}
      <header className="border-b bg-white">
        <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:px-8 flex flex-wrap items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white">
              <Activity className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight truncate">Infrastructure Console</h1>
              <p className="text-xs text-zinc-500 truncate">Live health checks across the provisioned stack</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            {overall && (
              <span className={cn("inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium", overall.cls)}>
                <span className={cn("h-2 w-2 rounded-full", overall.dot, loading && "animate-pulse")} />
                {overall.label}
              </span>
            )}
            <label className="flex items-center gap-2 text-xs text-zinc-600 select-none">
              <Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} aria-label="Toggle auto refresh" />
              Auto 30s
            </label>
            <Button variant="outline" size="sm" onClick={fetchStatus} disabled={loading} className="gap-2">
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* Summary strip */}
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {counts.map((c) => (
            <div key={c.label} className="rounded-xl border bg-white px-4 py-3">
              <p className={cn("text-2xl font-semibold tabular-nums", c.cls)}>{loading && !status ? "-" : c.value}</p>
              <p className="text-xs text-zinc-500">{c.label}</p>
            </div>
          ))}
        </div>

        {/* Alert history */}
        {status && (
          <Card className="mb-6">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <BellRing className="h-4 w-4 text-amber-600" aria-hidden="true" />
                Alert history
                <span className="text-xs font-normal text-zinc-400">
                  emails sent on operational &rarr; down transitions (15 min cooldown)
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {(status.alerts?.length ?? 0) === 0 ? (
                <p className="text-xs text-zinc-500 flex items-center gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 text-zinc-300" aria-hidden="true" />
                  No downtime alerts recorded. All clear.
                </p>
              ) : (
                <ul className="max-h-40 overflow-y-auto chat-scroll space-y-2">
                  {status.alerts!.map((a, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-2 text-xs border-b border-zinc-100 pb-2 last:border-0 last:pb-0">
                      <span className="text-zinc-400 tabular-nums shrink-0">{new Date(a.at).toLocaleString()}</span>
                      <span className="font-medium text-zinc-700">{a.serviceName}</span>
                      <span className="text-zinc-500">
                        {STATUS_CONFIG[a.previous]?.label ?? a.previous} &rarr; {STATUS_CONFIG[a.current]?.label ?? a.current}
                      </span>
                      {a.emailed && <Badge variant="outline" className="font-normal text-[10px]">email sent</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}

        <div className="grid gap-6 lg:grid-cols-3">
          {/* Status grid */}
          <section aria-label="Service status" className="lg:col-span-2">
            {error && !status && (
              <Card className="border-rose-200 bg-rose-50">
                <CardContent className="p-4 text-sm text-rose-700">
                  Failed to load status: {error}. <button onClick={fetchStatus} className="underline">Retry</button>
                </CardContent>
              </Card>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              {loading && !status
                ? Array.from({ length: 8 }).map((_, i) => (
                    <Card key={i} className="p-0">
                      <CardContent className="p-4 space-y-3">
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-9 w-9 rounded-lg" />
                          <div className="space-y-2 flex-1">
                            <Skeleton className="h-4 w-1/2" />
                            <Skeleton className="h-3 w-2/3" />
                          </div>
                        </div>
                        <Skeleton className="h-3 w-full" />
                        <Skeleton className="h-3 w-3/4" />
                      </CardContent>
                    </Card>
                  ))
                : services.map((svc) => {
                    const Icon = SERVICE_ICONS[svc.id] ?? Activity;
                    const cfg = STATUS_CONFIG[svc.status];
                    return (
                      <Card key={svc.id} className={cn("transition-colors", cfg.ring)}>
                        <CardHeader className="pb-2">
                          <div className="flex items-start gap-3">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-zinc-50">
                              <Icon className="h-4.5 w-4.5 text-zinc-700" aria-hidden="true" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <CardTitle className="text-sm font-semibold leading-tight truncate">{svc.name}</CardTitle>
                              <p className="text-xs text-zinc-500 truncate">{svc.description}</p>
                            </div>
                            <Badge variant="outline" className={cn("gap-1.5 shrink-0 font-normal", cfg.badgeClass)}>
                              <span className={cn("h-1.5 w-1.5 rounded-full", cfg.dot)} />
                              {cfg.label}
                            </Badge>
                          </div>
                        </CardHeader>
                        <CardContent className="pt-0">
                          <p className="text-xs text-zinc-600 line-clamp-2">{svc.details}</p>
                          {svc.meta && svc.meta.length > 0 && (
                            <dl className="mt-3 space-y-1 border-t pt-2">
                              {svc.meta.map((m) => (
                                <div key={m.label} className="flex items-baseline justify-between gap-2 text-xs">
                                  <dt className="text-zinc-400 shrink-0">{m.label}</dt>
                                  <dd className="font-medium text-zinc-700 truncate text-right" title={m.value}>{m.value}</dd>
                                </div>
                              ))}
                            </dl>
                          )}
                          {status?.uptime?.[svc.id] && (
                            <div className="mt-3 border-t pt-2 flex items-center gap-2">
                              <div className="flex items-end gap-[3px] h-4" aria-hidden="true">
                                {status.uptime[svc.id].recent.slice(-40).map((lvl, i) => (
                                  <span
                                    key={i}
                                    title={`${lvl} · sweep ${i + 1}`}
                                    className={cn("w-[5px] rounded-[2px] h-full", DOT_COLORS[lvl])}
                                  />
                                ))}
                              </div>
                              <span className="text-[11px] text-zinc-500 ml-auto tabular-nums">
                                {status.uptime[svc.id].pct}% uptime · last 20 sweeps
                              </span>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
            </div>
            {status && (
              <p className="mt-4 text-center text-xs text-zinc-400">
                Last checked {new Date(status.checkedAt).toLocaleTimeString()} · full sweep took {status.totalMs} ms
              </p>
            )}
          </section>

          {/* AI chat */}
          <aside aria-label="AI assistant" className="lg:col-span-1">
            <Card className="flex flex-col lg:sticky lg:top-6 h-[560px]">
              <CardHeader className="pb-3 border-b">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white">
                    <Bot className="h-4 w-4" aria-hidden="true" />
                  </span>
                  AI Assistant
                  <Badge variant="secondary" className="ml-auto font-normal">{chatProvider}</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col gap-3 p-4 min-h-0">
                <div ref={chatScrollRef} className="flex-1 overflow-y-auto max-h-[380px] space-y-3 pr-1 chat-scroll">
                  {messages.map((m, i) => (
                    <div key={i} className={cn("flex gap-2", m.role === "user" && "justify-end")}>
                      {m.role === "assistant" && (
                        <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-100">
                          <Bot className="h-3.5 w-3.5 text-zinc-600" aria-hidden="true" />
                        </span>
                      )}
                      <div
                        className={cn(
                          "max-w-[85%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap",
                          m.role === "user" ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-800",
                        )}
                      >
                        {m.content}
                      </div>
                      {m.role === "user" && (
                        <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-900 text-white">
                          <User className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      )}
                    </div>
                  ))}
                  {chatLoading && (
                    <div className="flex gap-2">
                      <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-100">
                        <Bot className="h-3.5 w-3.5 text-zinc-600" aria-hidden="true" />
                      </span>
                      <div className="rounded-2xl bg-zinc-100 px-3 py-2 text-sm text-zinc-500">Thinking…</div>
                    </div>
                  )}
                </div>
                {chatError && <p className="text-xs text-rose-600">{chatError}</p>}
                <form
                  className="flex gap-2 pt-1 border-t"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendChat(chatInput);
                  }}
                >
                  <Input
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Ask about your stack…"
                    aria-label="Chat message"
                    disabled={chatLoading}
                    className="flex-1"
                  />
                  <Button type="submit" size="icon" disabled={chatLoading || !chatInput.trim()} aria-label="Send message">
                    <Send className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </form>
              </CardContent>
            </Card>
          </aside>
        </div>
      </main>

      {/* Sticky footer */}
      <footer className="mt-auto border-t bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-zinc-500 sm:px-6 lg:px-8">
          <p>
            <span className="font-medium text-zinc-700">zcode-app</span> · Next.js 16 · checks run server-side every {REFRESH_INTERVAL_MS / 1000}s
          </p>
          <a
            href="https://github.com/payswapdotorg/zcode-app"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 hover:text-zinc-900 transition-colors"
          >
            <Github className="h-3.5 w-3.5" aria-hidden="true" />
            github.com/payswapdotorg/zcode-app
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
}
