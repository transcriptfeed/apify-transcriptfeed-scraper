# YouTube Transcript API Scraper — TranscriptFeed

Extract timestamped YouTube transcripts in JSON, Markdown, SRT, or plain text alongside chapter-aware RAG chunks, public video metadata, channel uploads, playlists, and keyword search.

> **Independent Notice:** TranscriptFeed is an independent software service unaffiliated with Google LLC or YouTube.

## Modes

- `transcript`: Extract captions for up to 200 video IDs or URLs per run (language fallback lists, noise stripping, optional chapter-aware RAG chunking).
- `video`: Fetch structured public video metadata, chapters, duration, view count, and available caption languages.
- `channel_latest`: List the latest 15 channel uploads via Atom RSS with UTC timestamps and Shorts detection.
- `channel_videos`: Paginate public uploads across `videos`, `shorts`, or `streams` sorted by `latest`, `popular`, or `oldest`.
- `playlist`: Expand paginated public playlist items.
- `search`: Search public videos and Shorts with sort, upload date, and duration filters.

Set `extractTranscripts: true` in any discovery mode (`channel_latest`, `channel_videos`, `playlist`, `search`) to automatically fetch captions for each discovered video.

## Pay-Per-Event Pricing

- `apify-actor-start`: `$0.001` per run start
- `transcript-extracted`: `$0.003` per successfully extracted transcript (`$3.00 / 1,000`; `$0` when captions are unavailable or requests fail)
- `video-fetched`: `$0.003` per successfully retrieved video metadata record or discovery item (`$3.00 / 1,000`; `$0` on errors)
- `apify-default-dataset-item`: **disabled**

## Required Environment Secret (Actor Console)

Set `TRANSCRIPTFEED_API_KEY` as an encrypted secret environment variable in Apify Console (using the dedicated `apify-service` key). Never commit secrets to source control.
