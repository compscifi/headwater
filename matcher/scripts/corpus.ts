import { fileURLToPath } from "node:url";

export const ORIGINALS_DIR = fileURLToPath(new URL("../test-images/originals/", import.meta.url));
export const GENERATED_DIR = fileURLToPath(new URL("../test-images/generated/", import.meta.url));

export interface Source {
  slug: string;
  /** Wikimedia Commons file title. */
  title: string;
  license: string;
  author: string;
}

/** Every original in test-images/originals, fetched by scripts/fetch-sources.ts. */
export const SOURCES: readonly Source[] = [
  { slug: "flood-aerial-a", title: "File:FEMA - 37265 - Flooded neighborhood in Texas.jpg", license: "Public domain (FEMA, US federal government work)", author: "Jacinta Quesada / FEMA" },
  { slug: "flood-aerial-b", title: "File:FEMA - 37268 - Flooded neighborhood in Texas.jpg", license: "Public domain (FEMA, US federal government work)", author: "Jacinta Quesada / FEMA" },
  { slug: "flood-street", title: "File:Flooded street and vehicles.JPG", license: "CC0 1.0", author: "MarkBuckawicki" },
  { slug: "bike-protest-a", title: "File:July 30 Bike Protest crowd 01.jpg", license: "Public domain (Flickr public domain dedication, per Commons)", author: "Ian McCausland" },
  { slug: "bike-protest-b", title: "File:July 30 Bike Protest crowd 04.jpg", license: "Public domain (Flickr public domain dedication, per Commons)", author: "Ian McCausland" },
  { slug: "eiffel-lightning", title: "File:Lightning striking the Eiffel Tower - NOAA.jpg", license: "Public domain (photo 1902; NOAA Photo Library)", author: "Gabriel Loppé" },
  { slug: "eiffel-lightning-edit", title: "File:Lightning striking the Eiffel Tower - NOAA edit.jpg", license: "Public domain (derivative of the 1902 photo)", author: "Gabriel Loppé; edit by a Commons user" },
  { slug: "eiffel-lightning-scan", title: "File:Www.photolib.noaa.gov-bigs-wea00602.jpg", license: "Public domain (photo 1902; NOAA Photo Library)", author: "Gabriel Loppé" },
  { slug: "lighthouse", title: "File:Lime Point Lighthouse, SW view.jpg", license: "Public domain (released by the author, own work)", author: "Radomianin" },
  { slug: "market-a", title: "File:Street market in Hanoi, 2003 July 11.jpg", license: "CC0 1.0", author: "Syced" },
  { slug: "market-b", title: "File:Street market in Hanoi, 2003 July 13.jpg", license: "CC0 1.0", author: "Syced" },
];

/** Originals that get the synthetic transform set. */
export const BASES = ["flood-aerial-a", "flood-street", "bike-protest-a", "eiffel-lightning", "lighthouse", "market-a"] as const;

/** Real copies found on Commons: [viral, candidate]. */
export const REAL_POSITIVES: readonly [string, string][] = [
  ["eiffel-lightning", "eiffel-lightning-edit"],
  ["eiffel-lightning", "eiffel-lightning-scan"],
];

/** Different photos of the same scene, same photographer, same day. */
export const HARD_NEGATIVES: readonly [string, string][] = [
  ["flood-aerial-a", "flood-aerial-b"],
  ["bike-protest-a", "bike-protest-b"],
  ["market-a", "market-b"],
];
