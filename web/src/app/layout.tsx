import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Libre_Franklin, Source_Serif_4 } from "next/font/google";

import { PIPELINE_CONNECTED } from "@/lib/pipeline-status";

import "./globals.css";

const serif = Source_Serif_4({
  subsets: ["latin"],
  variable: "--font-serif",
  axes: ["opsz"],
  style: ["normal", "italic"],
});

const sans = Libre_Franklin({
  subsets: ["latin"],
  variable: "--font-sans",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Headwater",
  description: PIPELINE_CONNECTED
    ? "Trace anything upstream. Find the earliest copy of a viral post or image on X, Reddit and the web, and see how its caption changed."
    : "Trace anything upstream. A receipt for where a viral post or image came from. In development: the trace pipeline is not connected yet.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
