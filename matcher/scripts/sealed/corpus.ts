/**
 * The sealed held-out corpus. Thresholds are never tuned on it: it was
 * chosen and committed before the matcher/v2 changes, and is only run to
 * report a number. Images are not committed; `npm run sealed:fetch`
 * downloads them into test-images/sealed/ (git-ignored).
 */
import { fileURLToPath } from "node:url";

export const SEALED_DIR = fileURLToPath(new URL("../../test-images/sealed/", import.meta.url));

export interface SealedPhoto {
  slug: string;
  /** Wikimedia Commons file title. */
  title: string;
}

export interface SealedFrames {
  slug: string;
  /** Commons video title; frames are cut from its 1080p or 720p transcode. */
  title: string;
  /** Seconds into the video. */
  times: readonly number[];
}

/** All public domain or CC0 on Commons; fetch.ts refuses any other licence. */
export const SEALED_PHOTOS: readonly SealedPhoto[] = [
  { slug: "kilauea-night", title: "File:Kilauea volcano eruption in May 2018.jpg" },
  { slug: "iceland-eruption", title: "File:Iceland Volcano Eruption 19 December 2023.jpg" },
  { slug: "haboob-a", title: "File:Haboob in Iraq DVIDS114074.jpg" },
  { slug: "haboob-b", title: "File:Haboob in Iraq DVIDS114075.jpg" },
  { slug: "quake-3", title: "File:2023 Turkey Earthquake Damage 3.jpg" },
  { slug: "quake-4", title: "File:2023 Turkey Earthquake Damage 4.jpg" },
  { slug: "fireworks", title: "File:Fireworks over the city, Quebec City.jpg" },
  { slug: "cars-floating", title: "File:FEMA - IMG 0401MEB - Cars Floating in Houston Street.jpg" },
  { slug: "stadium-1", title: "File:Fans entering Ohio Stadium - DPLA - f8d97acca5fae254e5d0b53ce3bac037 (page 1).jpg" },
  { slug: "stadium-4", title: "File:Fans entering Ohio Stadium - DPLA - f8d97acca5fae254e5d0b53ce3bac037 (page 4).jpg" },
  { slug: "stadium-5", title: "File:Fans entering Ohio Stadium - DPLA - f8d97acca5fae254e5d0b53ce3bac037 (page 5).jpg" },
  { slug: "capitol-snow", title: "File:Flickr - USCapitol - U.S. Capitol Building in Snow - February 2010 Blizzard.jpg" },
  { slug: "shark", title: "File:PMNM - Galapagos shark approaches NOAA scientists at Pioneer Bank (31892939680).jpg" },
];

export const SEALED_VIDEOS: readonly SealedFrames[] = [
  { slug: "falls", title: "File:Lower Falls (33859964445).webm", times: [4, 4.5, 6, 14] },
  { slug: "creek", title: "File:Minute Out In It- Hermit Creek - Pools and Pour-offs (b-roll) (7120191335).webm", times: [15, 15.5, 16, 17] },
];

/** Originals that get every transform. */
export const SEALED_BASES = ["kilauea-night", "iceland-eruption", "haboob-a", "quake-3", "fireworks", "cars-floating", "stadium-1", "capitol-snow", "shark"] as const;

/** Different photos of one event by one photographer on one day. */
export const SEALED_HARD_NEGATIVES: readonly [string, string][] = [
  ["haboob-a", "haboob-b"], // same storm, same base, different subject
  ["quake-3", "quake-4"],
  ["stadium-1", "stadium-4"],
  ["stadium-4", "stadium-5"],
];
