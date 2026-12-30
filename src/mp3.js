// MP3 playback without ffmpeg. The .exe has no ffmpeg, so an uploaded .mp3 is decoded here
// with a small WASM decoder, then turned into 48 kHz stereo PCM like the WAV reader does.
import fs from 'node:fs';
import { MPEGDecoder } from 'mpg123-decoder';
import { floatToPcm48kStereo } from './pcm.js';
import { codecPcmStream } from './formats.js';

/** True when the file name looks like MP3 and the first bytes are an MP3 frame or a tag. */
export function isMp3(file) {
  if (typeof file !== 'string' || !/\.mp3$/i.test(file)) return false;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(3);
    const read = fs.readSync(fd, head, 0, 3, 0);
    if (read < 2) return false;
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return true; // "ID3"
    return head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

/** Whole file to 48 kHz stereo PCM. Throws when the file is not MP3. */
export async function mp3ToPcm(file) {
  const data = fs.readFileSync(file);
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { channelData, sampleRate } = decoder.decode(new Uint8Array(data));
    return floatToPcm48kStereo(channelData, sampleRate);
  } finally {
    decoder.free();
  }
}

/**
 * PCM stream for an MP3 file, or null when the file is not MP3. The file is fed
 * to the decoder in small chunks so playback can start after the first frame
 * instead of waiting for the whole file to decode.
 */
export function mp3PcmStream(file) {
  if (!isMp3(file)) return null;
  return codecPcmStream(file, 'mp3');
}
