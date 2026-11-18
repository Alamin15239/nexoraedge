import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "NexoraEdge — Cloud Hosting, Domains & Edge Infrastructure",
  description:
    "NexoraEdge is a modern hosting platform: blazing-fast NVMe web hosting, domain registration and edge infrastructure at prices that scale with you.",
  keywords: ["web hosting", "domains", "cloud hosting", "NVMe", "SSL", "NexoraEdge"],
  authors: [{ name: "NexoraEdge" }],
  icons: {
    icon: "/logo.svg",
  },
  openGraph: {
    title: "NexoraEdge — Cloud Hosting & Domains",
    description: "Blazing-fast NVMe hosting and domain registration from $2.99/mo.",
    siteName: "NexoraEdge",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
