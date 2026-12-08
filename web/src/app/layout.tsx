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

export const metadata: Metadata = {
  title: "Headwater",
  description:
    "Trace anything upstream. Find the earliest copy of a viral post or image on X, Reddit and the web, and see how its caption changed.",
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
