import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { ConsoleHeader } from "@/components/console/header";
import "../globals.css";

// Root layout for the management console (/admin). Uses Tailwind + shadcn/ui.
// The public site has its own root layout in app/(site) with the 映集 styles.

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "管理后台 · 映集", template: "%s · 管理后台" },
  robots: { index: false },
};

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-background">
        <ConsoleHeader />
        <main className="flex-1">{children}</main>
        <Toaster theme="dark" richColors position="top-center" />
      </body>
    </html>
  );
}
