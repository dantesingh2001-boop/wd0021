// Startup warm-up for the playback pipeline.
//
// The very first `prism.opus.Encoder` creation loads the Opus codec module
// (~0.5 s for opusscript) and the first WASM audio decoder compiles its module
// (~0.2 s). Doing both once at server start means the first Play from the panel
// reaches Discord in tens of milliseconds instead of half a second or more.
import prism from 'prism-media';

let warmed = false;

export function warmPlayer() {
  if (warmed) return true;
  try {
    // Creating one encoder initializes the shared codec module, and encoding
    // one silent frame forces the opusscript encoder runtime to spin up too.
    const encoder = new prism.opus.Encoder({ channels: 2, rate: 48000, frameSize: 960 });
    try {
      const silent = Buffer.alloc(960 * 2 * 2);
      encoder._encode?.(silent);
    } catch {}
    try {
      encoder.destroy?.();
    } catch {}
    const volume = new prism.VolumeTransformer({ type: 's16le', volume: 1 });
    try {
      volume.destroy?.();
    } catch {}
    warmed = true;
    return true;
  } catch {
    return false;
  }
}
