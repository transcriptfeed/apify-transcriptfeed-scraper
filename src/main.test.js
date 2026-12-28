import assert from 'node:assert/strict'
import test from 'node:test'
import { runActorWorkflow } from './main.js'

test('transcript mode extracts JSON captions, strips billing fields, never sends stt_fallback, and skips charging on 404', async () => {
  const seenUrls = []
  const pushed = []
  const charged = []

  const summary = await runActorWorkflow({
    input: {
      mode: 'transcript',
      videos: ['M7lc1UVf-VE', 'missing0001'],
      lang: 'en,auto',
      format: 'json',
      stripNoise: true,
      chunkTokens: 512,
      overlapTokens: 64,
      includeSegments: false,
      sttFallback: true,
    },
    apiKey: 'tf_test_key',
    baseUrl: 'https://transcriptfeed.test',
    fetchImpl: async (url) => {
      seenUrls.push(String(url))
      if (String(url).includes('missing0001')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'captions_unavailable',
              message: 'No captions available.',
              request_id: 'req-2',
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          video_id: 'M7lc1UVf-VE',
          title: 'Demo',
          channel: 'Google Developers',
          language: 'en',
          transcript_source: 'native_caption',
          duration_seconds: 120,
          format: 'json',
          chunks: [],
          credits_charged: 1,
          stt_billed_seconds: 0,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    pushData: async (item) => pushed.push(item),
    charge: async ({ eventName, count }) => {
      charged.push({ eventName, count })
      return { eventChargeLimitReached: false }
    },
    log: { info: () => {} },
  })

  assert.equal(seenUrls.length, 2)
  assert.equal(seenUrls[0].includes('stt_fallback'), false)
  assert.equal(seenUrls[0].includes('chunk_tokens=512'), true)
  assert.equal(summary.processed, 2)
  assert.equal(summary.chargedTranscripts, 1)
  assert.deepEqual(charged, [{ eventName: 'transcript-extracted', count: 1 }])
  assert.equal(pushed[0].status, 'ok')
  assert.equal('credits_charged' in pushed[0], false)
  assert.equal(pushed[1].status, 'error')
  assert.equal(pushed[1].error_code, 'captions_unavailable')
})

test('video mode charges video-fetched and stops when eventChargeLimitReached is true', async () => {
  const pushed = []
  const charged = []
  const summary = await runActorWorkflow({
    input: { mode: 'video', videos: ['vid00000001', 'vid00000002'] },
    apiKey: 'tf_test_key',
    baseUrl: 'https://transcriptfeed.test',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ video_id: 'vid00000001', title: 'One', credits_charged: 1 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    pushData: async (item) => pushed.push(item),
    charge: async ({ eventName, count }) => {
      charged.push({ eventName, count })
      return { eventChargeLimitReached: true }
    },
    log: { info: () => {} },
  })

  assert.equal(summary.processed, 1)
  assert.equal(summary.chargedVideos, 1)
  assert.equal(summary.limitReached, true)
  assert.deepEqual(charged, [{ eventName: 'video-fetched', count: 1 }])
})

test('playlist mode with extractTranscripts expands items and charges transcript-extracted', async () => {
  const pushed = []
  const charged = []
  const summary = await runActorWorkflow({
    input: {
      mode: 'playlist',
      playlist: 'PLtest123',
      maxItems: 2,
      extractTranscripts: true,
    },
    apiKey: 'tf_test_key',
    baseUrl: 'https://transcriptfeed.test',
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/youtube/playlist')) {
        return new Response(
          JSON.stringify({
            playlist_id: 'PLtest123',
            items: [{ video_id: 'abc00000001', title: 'A' }],
            next_cursor: null,
            has_more: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          video_id: 'abc00000001',
          title: 'A',
          language: 'en',
          transcript_source: 'native_caption',
          duration_seconds: 60,
          format: 'json',
          segments: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    pushData: async (item) => pushed.push(item),
    charge: async ({ eventName, count }) => {
      charged.push({ eventName, count })
      return { eventChargeLimitReached: false }
    },
    log: { info: () => {} },
  })

  assert.equal(summary.chargedTranscripts, 1)
  assert.equal(summary.chargedVideos, 0)
  assert.deepEqual(charged, [{ eventName: 'transcript-extracted', count: 1 }])
  assert.equal(pushed[0].video_id, 'abc00000001')
})
