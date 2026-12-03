import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Infrastructure Console - Live Service Health",
  description:
    "Real-time health dashboard for Upstash Redis, Cloudflare R2, LiveKit, Neon, Vercel, Composio, E2B, GitHub, and Resend - with a built-in AI assistant.",
  keywords: ["infrastructure", "status page", "Next.js", "monitoring", "Upstash", "Cloudflare R2", "LiveKit", "Neon"],
  authors: [{ name: "payswapdotorg" }],
  icons: {
    icon: "https://z-cdn.chatglm.cn/z-ai/static/logo.svg",
  },
  openGraph: {
    title: "Infrastructure Console",
    description: "Live health checks across the provisioned cloud stack",
    siteName: "zcode-app",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
