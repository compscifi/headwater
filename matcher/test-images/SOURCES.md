# Test image sources

Every file in `originals/` is a public-domain or CC0 photo from Wikimedia Commons. Each was downloaded as Commons' 1280 px rendition and re-encoded with sharp at a long side of at most 1024 px (JPEG, mozjpeg, under 300 KB). `scripts/fetch-sources.ts` re-creates them; the list it uses is `scripts/corpus.ts`.

`generated/` is not committed. `npm run transforms` (also run by `npm test` and `npm run eval`) rebuilds it from the originals, including the identical-chrome screenshots (`generated/chrome/`) and the composites, stickers and meme text (`generated/composites/`).

| File | Commons page | Licence on Commons | Author | Role |
| --- | --- | --- | --- | --- |
| `flood-aerial-a.jpg` | [FEMA - 37265 - Flooded neighborhood in Texas](https://commons.wikimedia.org/wiki/File:FEMA_-_37265_-_Flooded_neighborhood_in_Texas.jpg) | Public domain (FEMA, US federal government work) | Jacinta Quesada / FEMA | base for transforms |
| `flood-aerial-b.jpg` | [FEMA - 37268 - Flooded neighborhood in Texas](https://commons.wikimedia.org/wiki/File:FEMA_-_37268_-_Flooded_neighborhood_in_Texas.jpg) | Public domain (FEMA, US federal government work) | Jacinta Quesada / FEMA | hard negative for `flood-aerial-a` (same flood, same photographer, different frame) |
| `flood-street.jpg` | [Flooded street and vehicles](https://commons.wikimedia.org/wiki/File:Flooded_street_and_vehicles.JPG) | CC0 1.0 | MarkBuckawicki | base for transforms |
| `bike-protest-a.jpg` | [July 30 Bike Protest crowd 01](https://commons.wikimedia.org/wiki/File:July_30_Bike_Protest_crowd_01.jpg) | Public domain (Flickr public-domain dedication, per Commons) | Ian McCausland | base for transforms |
| `bike-protest-b.jpg` | [July 30 Bike Protest crowd 04](https://commons.wikimedia.org/wiki/File:July_30_Bike_Protest_crowd_04.jpg) | Public domain (Flickr public-domain dedication, per Commons) | Ian McCausland | hard negative for `bike-protest-a` (same protest, different frame) |
| `eiffel-lightning.jpg` | [Lightning striking the Eiffel Tower - NOAA](https://commons.wikimedia.org/wiki/File:Lightning_striking_the_Eiffel_Tower_-_NOAA.jpg) | Public domain (1902 photo, NOAA Photo Library) | Gabriel Loppé | base for transforms |
| `eiffel-lightning-edit.jpg` | [Lightning striking the Eiffel Tower - NOAA edit](https://commons.wikimedia.org/wiki/File:Lightning_striking_the_Eiffel_Tower_-_NOAA_edit.jpg) | Public domain (derivative of the 1902 photo) | Gabriel Loppé, edited by a Commons user | real-world copy: restored and re-cropped |
| `eiffel-lightning-scan.jpg` | [Www.photolib.noaa.gov-bigs-wea00602](https://commons.wikimedia.org/wiki/File:Www.photolib.noaa.gov-bigs-wea00602.jpg) | Public domain (1902 photo, NOAA Photo Library) | Gabriel Loppé | real-world copy: scan of the printed page, with margin and printed caption |
| `lighthouse.jpg` | [Lime Point Lighthouse, SW view](https://commons.wikimedia.org/wiki/File:Lime_Point_Lighthouse,_SW_view.jpg) | Public domain (released by the author, own work) | Radomianin | base for transforms |
| `market-a.jpg` | [Street market in Hanoi, 2003 July 11](https://commons.wikimedia.org/wiki/File:Street_market_in_Hanoi,_2003_July_11.jpg) | CC0 1.0 | Syced | base for transforms |
| `market-b.jpg` | [Street market in Hanoi, 2003 July 13](https://commons.wikimedia.org/wiki/File:Street_market_in_Hanoi,_2003_July_13.jpg) | CC0 1.0 | Syced | hard negative for `market-a` (same market, same day, different stall) |

Licences were read from each file's Commons metadata (`LicenseShortName`, `License`) on Dec 6, 2026.

The caption and screenshot transforms draw text with whatever of DejaVu Sans, Liberation Sans, Arial or Helvetica fontconfig finds. The names in the fake screenshots and text post ("Daily Viral Clips", "@dailyviralclips", "r/OldSchoolCool", "u/throwaway_8812", "Harbor City Desk", "@harborcitydesk") and their captions were made up for the test. The sealed held-out transforms (`scripts/sealed/eval.ts`) do the same ("Storm Watch Live", "@stormwatchlive", "The Daily Ledger", "Network 24"), and so do the identical-chrome screenshots (`scripts/chrome.ts`: "Riverside Alerts", "@riversidealerts", "harbourwatch", "r/CityWeather", "u/stormchaser_ed", "u/northside_rain"). Any real account with one of those names has nothing to do with it.
