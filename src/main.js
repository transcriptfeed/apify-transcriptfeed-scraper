import { pathToFileURL } from 'node:url'
import { Actor } from 'apify'

const DEFAULT_BASE_URL = 'https://transcriptfeed.com'
const REQUEST_TIMEOUT_MS = 30_000
const MAX_VIDEOS_PER_RUN = 200
const MAX_DISCOVERY_ITEMS = 100

const VALID_MODES = new Set([
  'transcript',
  'video',
  'channel_latest',
  'channel_videos',
  'playlist',
  'search',
])

export function resolveConfig(env = process.env) {
  const apiKey = env.TRANSCRIPTFEED_API_KEY?.trim() ?? ''
  if (!apiKey) {
    throw new Error('TRANSCRIPTFEED_API_KEY environment variable is required.')
  }
  const baseUrl = (env.TRANSCRIPTFEED_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
    /\/+$/,
    '',
  )
  return { apiKey, baseUrl }
}

function buildTranscriptParams(video, input) {
  const params = new URLSearchParams()
  params.set('video', String(video).trim())
  if (input.lang) params.set('lang', String(input.lang).trim())
  if (input.format) params.set('format', String(input.format).trim())
  if (input.stripNoise === true) params.set('strip_noise', 'true')
  if (typeof input.includeTimestamps === 'boolean') {
    params.set('include_timestamps', String(input.includeTimestamps))
  }
  if (Number.isInteger(input.chunkTokens)) {
    params.set('chunk_tokens', String(input.chunkTokens))
  }
  if (Number.isInteger(input.overlapTokens)) {
    params.set('overlap_tokens', String(input.overlapTokens))
  }
  if (input.includeSegments === false) {
    params.set('include_segments', 'false')
  }
  if (input.fresh === true) {
    params.set('fresh', 'true')
  }
  // Never request speech-to-text fallback from the Apify Actor.
  return params
}

async function fetchJsonOrText(url, apiKey, fetchImpl, expectFormat = 'json') {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: expectFormat === 'json' ? 'application/json' : '*/*',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const contentType = res.headers.get('content-type') || ''
  if (!res.ok) {
    let errorCode = `http_${res.status}`
    let message = `Request failed with HTTP ${res.status}`
    if (contentType.includes('application/json')) {
      const body = await res.json().catch(() => null)
      if (body?.error?.code) errorCode = String(body.error.code)
      if (body?.error?.message) message = String(body.error.message)
    }
    return { ok: false, status: res.status, errorCode, message }
  }
  if (contentType.includes('application/json')) {
    return { ok: true, status: res.status, format: 'json', data: await res.json() }
  }
  return { ok: true, status: res.status, format: expectFormat, text: await res.text() }
}

function clampMaxItems(raw) {
  if (!Number.isFinite(raw)) return 20
  return Math.max(1, Math.min(MAX_DISCOVERY_ITEMS, Math.floor(raw)))
}

async function chargeOrCheckStop(chargeFn, eventName, count = 1) {
  const result = await chargeFn({ eventName, count })
  return Boolean(result?.eventChargeLimitReached)
}

function stripBillingFields(obj) {
  if (!obj || typeof obj !== 'object') return obj
  const copy = { ...obj }
  delete copy.credits_charged
  delete copy.stt_billed_seconds
  delete copy.stt_billed_minutes
  return copy
}

export async function runActorWorkflow({
  input,
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = fetch,
  pushData,
  charge,
  log = console,
}) {
  const mode = String(input?.mode || 'transcript').trim()
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Unsupported mode: ${mode}`)
  }

  let limitReached = false
  let processed = 0
  let chargedTranscripts = 0
  let chargedVideos = 0

  const fetchAndRecordTranscript = async (videoRef) => {
    const cleanRef = String(videoRef || '').trim()
    if (!cleanRef) return false
    const format = String(input.format || 'json').trim()
    const params = buildTranscriptParams(cleanRef, input)
    const url = `${baseUrl}/v1/youtube/transcript?${params.toString()}`
    const outcome = await fetchJsonOrText(url, apiKey, fetchImpl, format)
    processed += 1

    if (!outcome.ok) {
      await pushData({
        mode,
        status: 'error',
        video_id: cleanRef,
        error_code: outcome.errorCode,
        error_message: outcome.message,
      })
      return false
    }

    if (outcome.format === 'json') {
      await pushData({
        mode,
        status: 'ok',
        ...stripBillingFields(outcome.data),
      })
    } else {
      await pushData({
        mode,
        status: 'ok',
        video_id: cleanRef,
        format: outcome.format,
        content: outcome.text,
      })
    }

    chargedTranscripts += 1
    limitReached = await chargeOrCheckStop(charge, 'transcript-extracted', 1)
    return limitReached
  }

  if (mode === 'transcript') {
    const videos = Array.isArray(input.videos)
      ? input.videos.slice(0, MAX_VIDEOS_PER_RUN)
      : []
    if (videos.length === 0) {
      throw new Error('Provide at least one video ID or URL in "videos".')
    }
    for (const video of videos) {
      const shouldStop = await fetchAndRecordTranscript(video)
      if (shouldStop) {
        log.info?.('Event charge limit reached; stopping run cleanly.')
        break
      }
    }
  } else if (mode === 'video') {
    const videos = Array.isArray(input.videos)
      ? input.videos.slice(0, MAX_VIDEOS_PER_RUN)
      : []
    if (videos.length === 0) {
      throw new Error('Provide at least one video ID or URL in "videos".')
    }
    for (const video of videos) {
      const cleanRef = String(video || '').trim()
      if (!cleanRef) continue
      const params = new URLSearchParams({ video: cleanRef })
      if (input.fresh === true) params.set('fresh', 'true')
      const outcome = await fetchJsonOrText(
        `${baseUrl}/v1/youtube/video?${params.toString()}`,
        apiKey,
        fetchImpl,
      )
      processed += 1
      if (!outcome.ok) {
        await pushData({
          mode,
          status: 'error',
          video_id: cleanRef,
          error_code: outcome.errorCode,
          error_message: outcome.message,
        })
        continue
      }
      await pushData({
        mode,
        status: 'ok',
        ...stripBillingFields(outcome.data),
      })
      chargedVideos += 1
      limitReached = await chargeOrCheckStop(charge, 'video-fetched', 1)
      if (limitReached) {
        log.info?.('Event charge limit reached; stopping run cleanly.')
        break
      }
    }
  } else {
    const maxItems = clampMaxItems(input.maxItems)
    let items = []

    if (mode === 'channel_latest') {
      const channel = String(input.channel || '').trim()
      if (!channel) throw new Error('"channel" is required for channel_latest mode.')
      const params = new URLSearchParams({
        channel,
        include_shorts: String(input.includeShorts !== false),
      })
      if (input.fresh === true) params.set('fresh', 'true')
      const outcome = await fetchJsonOrText(
        `${baseUrl}/v1/youtube/channel/latest?${params.toString()}`,
        apiKey,
        fetchImpl,
      )
      if (!outcome.ok) {
        throw new Error(`Channel latest lookup failed (${outcome.errorCode}): ${outcome.message}`)
      }
      items = Array.isArray(outcome.data?.items)
        ? outcome.data.items.slice(0, maxItems)
        : []
    } else if (mode === 'channel_videos') {
      const channel = String(input.channel || '').trim()
      if (!channel) throw new Error('"channel" is required for channel_videos mode.')
      let cursor = undefined
      while (items.length < maxItems) {
        const remaining = maxItems - items.length
        const params = new URLSearchParams({
          channel,
          tab: String(input.channelTab || 'videos'),
          sort: String(input.channelSort || 'latest'),
          limit: String(Math.min(50, remaining)),
        })
        if (cursor) params.set('cursor', cursor)
        if (input.fresh === true && !cursor) params.set('fresh', 'true')
        const outcome = await fetchJsonOrText(
          `${baseUrl}/v1/youtube/channel/videos?${params.toString()}`,
          apiKey,
          fetchImpl,
        )
        if (!outcome.ok) {
          throw new Error(`Channel videos lookup failed (${outcome.errorCode}): ${outcome.message}`)
        }
        const pageItems = Array.isArray(outcome.data?.items) ? outcome.data.items : []
        items.push(...pageItems)
        cursor = outcome.data?.next_cursor || undefined
        if (!outcome.data?.has_more || !cursor || pageItems.length === 0) break
      }
      items = items.slice(0, maxItems)
    } else if (mode === 'playlist') {
      const playlist = String(input.playlist || '').trim()
      if (!playlist) throw new Error('"playlist" is required for playlist mode.')
      let cursor = undefined
      while (items.length < maxItems) {
        const remaining = maxItems - items.length
        const params = new URLSearchParams({
          playlist,
          limit: String(Math.min(100, remaining)),
        })
        if (cursor) params.set('cursor', cursor)
        if (input.fresh === true && !cursor) params.set('fresh', 'true')
        const outcome = await fetchJsonOrText(
          `${baseUrl}/v1/youtube/playlist?${params.toString()}`,
          apiKey,
          fetchImpl,
        )
        if (!outcome.ok) {
          throw new Error(`Playlist lookup failed (${outcome.errorCode}): ${outcome.message}`)
        }
        const pageItems = Array.isArray(outcome.data?.items) ? outcome.data.items : []
        items.push(...pageItems)
        cursor = outcome.data?.next_cursor || undefined
        if (!outcome.data?.has_more || !cursor || pageItems.length === 0) break
      }
      items = items.slice(0, maxItems)
    } else if (mode === 'search') {
      const query = String(input.query || '').trim()
      if (!query) throw new Error('"query" is required for search mode.')
      let cursor = undefined
      while (items.length < maxItems) {
        const remaining = maxItems - items.length
        const params = new URLSearchParams({
          q: query,
          type: String(input.searchType || 'video'),
          sort: String(input.searchSort || 'relevance'),
          limit: String(Math.min(25, remaining)),
        })
        if (input.uploadDate) params.set('upload_date', String(input.uploadDate))
        if (input.duration) params.set('duration', String(input.duration))
        if (cursor) params.set('cursor', cursor)
        if (input.fresh === true && !cursor) params.set('fresh', 'true')
        const outcome = await fetchJsonOrText(
          `${baseUrl}/v1/youtube/search?${params.toString()}`,
          apiKey,
          fetchImpl,
        )
        if (!outcome.ok) {
          throw new Error(`Search failed (${outcome.errorCode}): ${outcome.message}`)
        }
        const pageItems = Array.isArray(outcome.data?.items) ? outcome.data.items : []
        items.push(...pageItems)
        cursor = outcome.data?.next_cursor || undefined
        if (!outcome.data?.has_more || !cursor || pageItems.length === 0) break
      }
      items = items.slice(0, maxItems)
    }

    for (const item of items) {
      if (input.extractTranscripts === true && item?.video_id) {
        const shouldStop = await fetchAndRecordTranscript(item.video_id)
        if (shouldStop) {
          log.info?.('Event charge limit reached; stopping run cleanly.')
          break
        }
      } else {
        processed += 1
        await pushData({
          mode,
          status: 'ok',
          ...stripBillingFields(item),
        })
        chargedVideos += 1
        limitReached = await chargeOrCheckStop(charge, 'video-fetched', 1)
        if (limitReached) {
          log.info?.('Event charge limit reached; stopping run cleanly.')
          break
        }
      }
    }
  }

  return { processed, chargedTranscripts, chargedVideos, limitReached }
}

async function main() {
  await Actor.init()
  try {
    const input = (await Actor.getInput()) ?? {}
    const { apiKey, baseUrl } = resolveConfig(process.env)
    const summary = await runActorWorkflow({
      input,
      apiKey,
      baseUrl,
      pushData: (data) => Actor.pushData(data),
      charge: (params) => Actor.charge(params),
      log: console,
    })
    console.log(JSON.stringify({ event: 'actor.completed', ...summary }))
  } finally {
    await Actor.exit()
  }
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isEntrypoint) {
  await main()
}
