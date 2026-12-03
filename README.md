# Creature Habits resources

The dated JSON exports are still the input from Google Sheets. The generated `catalog/` gives BibleNest a passage-based view of that same data. Existing export filenames and formats are preserved.

## Read the catalog

- [`catalog/index.json`](catalog/index.json) lists book slugs, available chapters, and book-level `overviews` where the publisher identifies the video as a book summary. Show these alongside the chapter's resources when appropriate. Fetch only the chapter you need, for example [`catalog/chapters/genesis/1.json`](catalog/chapters/genesis/1.json).
- Every chapter contains `resources` and an `artByVerse` lookup. A resource has a stable `id`, `kind`, `url`, `assignment`, and a list of inclusive verse `ranges`. A `null` start means the start of the chapter, and a `null` end means the end of the chapter. `[null,null]` covers the whole chapter. Use range overlap for a verse or passage lookup. A missing chapter file means the index has no published resources for that chapter.
- `artByVerse` maps the verse where art should appear to the IDs in `resources`. The first ID is the lead image and the remaining IDs are the enlargement carousel, in source order. The same image URL appears only once in a chapter. For a reading spanning chapters, an image can match both chapters, with an inline placement in the starting chapter only. The catalog does not download or redistribute image or video files.
- [`catalog/topics.json`](catalog/topics.json) holds curated material for Explore More. [`catalog/review.json`](catalog/review.json) groups unresolved items by reason, with source dates, field names and representative occurrences. Record numbers are one-based export record positions, not Google Sheet row numbers.

`curated`, `publisher-title`, `filename`, and `commentary-url` describe the evidence used to place an item. `lectionary-slot` is provisional. It reflects the source column and should be labeled as such where accuracy matters. An AI image in a provisional slot uses the first verse of its reading, or verse 1 for a whole chapter. Compound cells with several possible resource assignments are held for review. BibleProject resources with unclear or topical titles need an explicit editorial assignment. YouTube metadata provides titles, not a guarantee of in-app playback.

## Publish an update

1. Edit the existing Google Sheet and export it as usual.
2. Apply editorial corrections in [`catalog-overrides.json`](catalog-overrides.json). Use the resource type and the normalized resource URL as the key. For ordinary YouTube watch and short links that means `https://www.youtube.com/watch?v=VIDEO_ID`. Include all references printed inside a sketchnote in `passages`, even when the title names only one. An art override can include an optional `displayAt` such as `"John 3:18"` within its assigned passage. Set `books` for a book overview, `exclude` for a resource that should be held back, or `topic` for Explore More.
3. Run `python3 tools/build_catalog.py` using Python 3.9 or newer. Inspect the chapter and review diff before publishing. Run `python3 tools/build_catalog.py --check` to check that the generated files match the inputs.

The normal build runs offline from tracked data. Use `--refresh-bibleproject` when a new video needs a title and `--refresh-commentary-index` to update the English Enduring Word chapter URL snapshot. Images hosted on Wix often expose an opaque URL instead of the original filename. Export the original filename/reference or supply an override for a verified placement. The builder can recognize a verse range in a visible filename such as `John 3,16-21.jpg`.

This catalog can be adopted independently of the existing Sheet publishing script. The live Viewer and Radial Resource Map must be connected to these chapter files before they use the new assignments.

## Google Sheet editorial sync

The [bound Apps Script](integrations/SheetCatalog.gs) replaces `editorial/sheet-decisions.json` on `chapter-resource-catalog` when approved decision cells change. It sends the original chapter, resource ID, decision, and Scripture references. Private editor notes and the rest of the spreadsheet stay in Sheets. The GitHub workflow validates the decisions and rebuilds chapter JSON on that same branch. Invalid or stale assignments stop the build before generated changes are committed.

1. In the native BibleNest Resource Editor Sheet, open **Extensions → Apps Script** and add `integrations/SheetCatalog.gs` as the bound script.
2. In GitHub, create a fine-grained token restricted to `RossBoone/Creature-Habits-json` with **Contents: Read and write**. Set it as the `GITHUB_CATALOG_TOKEN` script property. Give edit access to the bound script only to people allowed to use that token. Do not store the token in the sheet cells or the repo.
3. Run `installCatalogEditTrigger` from the editor once and authorize it. Reload the Sheet to use the **BibleNest Catalog** menu. Enter the target Scripture reference before selecting **Move**, **Add passage**, or **Set art verse**. Clear a decision to undo it on the next sync.
4. For a first check, enter `Psalm 118` in **Correct passages** on the flagged Genesis 1 music row, then select **Move**. Check the GitHub Actions run and both chapter files on the catalog branch. The live site is a separate rollout.
