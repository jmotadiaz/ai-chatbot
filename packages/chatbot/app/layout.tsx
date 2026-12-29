import React from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Providers } from "@/app/providers";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";
import { getSession } from "@/lib/features/auth/cached-auth";
import { getUser } from "@/lib/features/auth/queries";
const albertSans = localFont({
  src: [
    {
      path: "../public/fonts/albert-sans/albert-sans-v4-variable.ttf",
      weight: "100 900",
      style: "normal",
    },
    {
      path: "../public/fonts/albert-sans/albert-sans-v4-variable-italic.ttf",
      weight: "100 900",
      style: "italic",
    },
  ],
  // Match next/font/google defaults (text remains visible while the font loads).
  display: "swap",
  variable: "--font-albert-sans",
});

// Note: Fira Code local font file is not present under /public/fonts/fira-code right now.
// We keep the CSS variable working (used by globals.css) via a system-mono fallback below.
const systemMonoFallback =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";

export const metadata: Metadata = {
  title: "Chatbot",
  description:
    "Project to use different AI models to create a chatbot with Next.js and Vercel AI SDK",
};

export async function generateViewport(): Promise<Viewport> {
  const session = await getSession();
  const userEmail = session?.user?.email;

  let theme = "system";

  if (userEmail) {
    const [user] = await getUser(userEmail);
    if (user?.theme) {
      theme = user.theme;
    }
  }

  if (theme === "dark") {
    return {
      width: "device-width",
      initialScale: 1,
      maximumScale: 1,
      userScalable: false,
      interactiveWidget: "resizes-visual",
      viewportFit: "cover",
      themeColor: "#000000",
      colorScheme: "dark",
    };
  }

  if (theme === "light") {
    return {
      width: "device-width",
      initialScale: 1,
      maximumScale: 1,
      userScalable: false,
      interactiveWidget: "resizes-visual",
      viewportFit: "cover",
      themeColor: "#ffffff",
      colorScheme: "light",
    };
  }

  return {
    width: "device-width",
    initialScale: 1,
    maximumScale: 1,
    userScalable: false,
    interactiveWidget: "resizes-visual",
    viewportFit: "cover",
    themeColor: [
      { media: "(prefers-color-scheme: light)", color: "#ffffff" },
      { media: "(prefers-color-scheme: dark)", color: "#000000" },
    ],
    colorScheme: "light dark",
  };
}

interface RootLayoutProps {
  children: React.ReactNode;
}

const RootLayout: React.FC<RootLayoutProps> = ({ children }) => {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${albertSans.variable} antialiased`}
        style={
          {
            // Provide a safe default for --font-fira-code so --font-mono resolves.
            "--font-fira-code": systemMonoFallback,
          } as React.CSSProperties
        }
      >
        <Providers>
          {children}
          <Toaster />
        </Providers>
      </body>
    </html>
  );
};

export default RootLayout;
