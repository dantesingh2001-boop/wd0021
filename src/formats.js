// More sound formats without ffmpeg. Ogg Vorbis, Ogg Opus, FLAC, M4A/AAC and WebM are
// decoded by the small WASM decoders in @audio/decode, then turned into 48 kHz stereo PCM
// like the WAV and MP3 readers do. WAV/MP3 keep their lighter readers; the type is read
// from the file's own bytes, so a file with the wrong extension still plays.
//
// Decoding is streamed in small chunks (16 KB in, per-chunk PCM out) so the first
// sound reaches Discord almost immediately instead of waiting for a whole song decode.
import fs from 'node:fs';
import getType from 'audio-type';
import decode from '@audio/decode';
import { floatToPcm48kStereo, Pcm48kResampler, streamFromAsync } from './pcm.js';

// Audio types @audio/decode can read. Others still go through ffmpeg when it is around.
const DECODABLE = new Set(['mp3', 'flac', 'opus', 'oga', 'm4a', 'mp4', 'mov', 'wav', 'aac', 'webm', 'mkv']);
const INPUT_CHUNK = 16 * 1024;
// Yield PCM in 21 ms slices (one Opus frame is 20 ms) so the DSP chain and voice
// packet timer run in tiny steps and never stall on a whole decoded block.
const YIELD_BYTES = 4096;

function* pcmSlices(buf) {
  for (let off = 0; off < buf.length; off += YIELD_BYTES) {
    yield buf.subarray(off, Math.min(buf.length, off + YIELD_BYTES));
  }
}

/** Audio container/codec name from the first bytes of a file, or null. */
export function audioFileType(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(64);
    const read = fs.readSync(fd, head, 0, 64, 0);
    if (read < 8) return null;
    return getType(new Uint8Array(head.subarray(0, read))) || null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

/** True when the WASM decoders can read this file (no ffmpeg needed). */
export function hasWasmDecoder(file) {
  return DECODABLE.has(audioFileType(file));
}

/** Whole file to 48 kHz stereo PCM. Throws when the format cannot be decoded. */
export async function wasmToPcm(file) {
  const data = fs.readFileSync(file);
  const { channelData, sampleRate } = await decode(new Uint8Array(data));
  return floatToPcm48kStereo(channelData, sampleRate);
}

/**
 * Chunked decoder generator: feeds the file in 16 KB pieces to @audio/decode's
 * per-format stream decoder and yields 48 kHz stereo s16le PCM as soon as samples
 * are available. Memory stays tiny and the first chunk is ready in milliseconds.
 */
export async function* codecPcmChunks(file, type) {
  const make = decode[type];
  if (typeof make !== 'function') throw new Error(`No decoder for ${type}`);
  const decoder = await make();
  const input = fs.createReadStream(file, { highWaterMark: INPUT_CHUNK });
  const resampler = new Pcm48kResampler();
  try {
    for await (const chunk of input) {
      const decoded = await decoder(chunk);
      if (decoded?.channelData?.length) {
        const pcm = resampler.push(decoded.channelData, decoded.sampleRate);
        if (pcm.length) yield* pcmSlices(pcm);
      }
    }
    const flushed = await decoder();
    if (flushed?.channelData?.length) {
      const pcm = resampler.push(flushed.channelData, flushed.sampleRate);
      if (pcm.length) yield* pcmSlices(pcm);
    }
    const tail = resampler.flush();
    if (tail.length) yield* pcmSlices(tail);
  } finally {
    try {
      decoder.free?.();
    } catch {}
    try {
      input.destroy();
    } catch {}
  }
}

/** Backpressure-aware stream over codecPcmChunks. */
export function codecPcmStream(file, type) {
  return streamFromAsync(codecPcmChunks(file, type));
}

/** PCM stream for a decodable file, or null when it needs another decoder. */
export function wasmPcmStream(file) {
  const type = audioFileType(file);
  if (!DECODABLE.has(type)) return null;
  // WAV has its own tiny reader; decode.mp3 is used via src/mp3.js.
  if (type === 'wav') return null;
  return codecPcmStream(file, type);
}

/**
 * Initialize the common WASM decoders once at server startup so the first play
 * does not pay module load + WASM compile time.
 */
export async function warmDecoders() {
  for (const type of ['mp3', 'oga', 'opus', 'flac', 'aac', 'm4a', 'webm']) {
    try {
      const dec = await decode[type]();
      dec?.free?.();
    } catch {}
  }
}
