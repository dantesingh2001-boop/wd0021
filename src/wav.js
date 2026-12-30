// Tiny WAV reader: turns a 48 kHz stereo 16-bit PCM file into a stream.
// This lets the panel play sounds without ffmpeg (the .exe has no ffmpeg).
// PCM is pushed in small chunks so playback starts right away instead of
// processing the whole song before the first packet is sent.
import fs from 'node:fs';
import { streamFromAsync } from './pcm.js';

const CHUNK_BYTES = 4096; // 1024 frames = 21 ms at 48 kHz stereo, one Opus frame

async function* wavChunks(buf, start, end) {
  for (let pos = start; pos < end; pos += CHUNK_BYTES) {
    yield buf.subarray(pos, Math.min(end, pos + CHUNK_BYTES));
  }
}

export function wavPcmStream(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;

  let offset = 12;
  let fmt = null;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > buf.length) break;
    if (id === 'fmt ') {
      fmt = {
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    }
    if (id === 'data') {
      dataStart = body;
      dataSize = size;
      break;
    }
    offset = body + size + (size % 2);
  }

  if (!fmt || dataStart < 0 || fmt.rate !== 48000 || fmt.channels !== 2 || fmt.bits !== 16) return null;
  const dataEnd = dataStart + (dataSize - (dataSize % 4));
  return streamFromAsync(wavChunks(buf, dataStart, dataEnd));
}
