import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Source_Serif_4 } from "next/font/google";

import "./globals.css";

const sans = Geist({
  subsets: ["latin"],
  variable: "--font-sans",
});

const mono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
});

/** One latin italic instance, no optical-size axis: the voice for words someone else wrote, and nothing else. */
const said = Source_Serif_4({
  style: ["italic"],
  weight: ["400"],
  subsets: ["latin"],
  variable: "--font-said",
});

const host = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
const description = "Find the earliest copy of a viral post or image on X and Reddit, with the Bittensor subnet call behind every line.";

export const metadata: Metadata = {
  metadataBase: new URL(host ? `https://${host}` : "http://localhost:3000"),
  title: "Headwater",
  description,
  openGraph: { title: "Headwater", description, type: "website", siteName: "Headwater" },
  twitter: { card: "summary_large_image", title: "Headwater", description },
};

export const viewport: Viewport = {
  themeColor: "#0d0c0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${said.variable}`}>
      <body>{children}</body>
    </html>
  );
}
