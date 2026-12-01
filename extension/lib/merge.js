// Combine several downloaded Panopto streams into ONE .mkv file without
// re-encoding. Every camera/screen becomes its own video track (switch in
// VLC via Video > Video Track), every stream's sound becomes an audio track,
// and captions become a subtitle track. Tracks are shifted by Panopto's
// per-stream start offsets so they stay in sync.
import {
  Input, Output, BlobSource, StreamTarget, MkvOutputFormat, Mp4OutputFormat, ALL_FORMATS,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource, TextSubtitleSource,
} from '../vendor/mediabunny.min.mjs';

export function srtToVtt(srt) {
  return 'WEBVTT\n\n' + srt
    .replace(/\r/g, '')
    .replace(/^\uFEFF/, '')
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2')
    .replace(/^\d+\n(?=\d\d:\d\d:\d\d\.\d\d\d --> )/gm, '')
    .trim() + '\n';
}

// inputs: [{ blob, label, offset }]  (offset = seconds into the session)
// writable: a WritableStream accepting { type: 'write', data, position }
// format: 'mkv' (several tracks, captions) or 'mp4' (used to turn one .ts stream into .mp4)
export async function mergeToMkv({ inputs, captionsSrt, writable, duration, onProgress, signal, format = 'mkv' }) {
  const output = new Output({
    format: format === 'mp4' ? new Mp4OutputFormat({ fastStart: false }) : new MkvOutputFormat({ minimumClusterDuration: 2 }),
    target: new StreamTarget(writable, { chunked: true, chunkSize: 8 * 2 ** 20 }),
  });

  const entries = [];
  const opened = [];
  let firstVideo = true;
  let firstAudio = true;
  for (const inp of inputs) {
    const input = new Input({ source: new BlobSource(inp.blob), formats: ALL_FORMATS });
    opened.push(input);
    const tracks = [...await input.getVideoTracks(), ...await input.getAudioTracks()];
    if (!tracks.length) continue;
    const first = await input.getFirstTimestamp(tracks);
    const shift = (inp.offset || 0) - first;
    for (const track of tracks) {
      if (!track.codec) continue;
      const isVideo = track.isVideoTrack();
      const source = isVideo ? new EncodedVideoPacketSource(track.codec) : new EncodedAudioPacketSource(track.codec);
      const meta = {
        name: isVideo ? inp.label : `${inp.label} sound`,
        disposition: { default: isVideo ? firstVideo : firstAudio },
      };
      if (isVideo) { output.addVideoTrack(source, meta); firstVideo = false; }
      else { output.addAudioTrack(source, meta); firstAudio = false; }
      entries.push({ track, source, shift, isVideo, config: await track.getDecoderConfig(), sink: new EncodedPacketSink(track), first: true });
    }
  }
  if (!entries.some((e) => e.isVideo)) throw new Error('No video found to combine');

  let subs = null;
  if (captionsSrt && format === 'mkv') {
    subs = new TextSubtitleSource('webvtt');
    output.addSubtitleTrack(subs, { name: 'Captions', languageCode: 'eng' });
  }

  await output.start();
  if (subs) {
    try { await subs.add(srtToVtt(captionsSrt)); } catch (e) { console.warn('captions skipped', e); }
    subs.close();
  }

  // Merge all tracks in timestamp order (each track stays in decode order).
  for (const e of entries) {
    e.iter = e.sink.packets()[Symbol.asyncIterator]();
    e.head = (await e.iter.next()).value || null;
  }
  let lastReport = 0;
  for (;;) {
    if (signal && signal.aborted) {
      await output.cancel();
      throw new DOMException('Cancelled', 'AbortError');
    }
    let best = null;
    for (const e of entries) {
      if (e.head && (!best || e.head.timestamp + e.shift < best.head.timestamp + best.shift)) best = e;
    }
    if (!best) break;
    const p = best.head;
    const ts = Math.max(0, p.timestamp + best.shift);
    const packet = p.clone({ timestamp: ts });
    if (best.first) {
      await best.source.add(packet, { decoderConfig: best.config });
      best.first = false;
    } else {
      await best.source.add(packet);
    }
    best.head = (await best.iter.next()).value || null;
    if (!best.head) best.source.close();
    if (onProgress && duration && ts - lastReport > 5) {
      lastReport = ts;
      onProgress(Math.min(1, ts / duration));
    }
  }
  await output.finalize();
  for (const i of opened) { try { i.dispose(); } catch (e) { /* ignore */ } }
}
