// Runs only for the packaging self test (WD0021_SELFTEST=1).
// It tells us if the voice codec modules made it into the .exe.
module.exports = function checkCodec() {
  const out = [];
  for (const name of ['@discordjs/opus', 'opusscript']) {
    try {
      require(name);
      out.push(`${name}: ok`);
    } catch (err) {
      out.push(`${name}: ${err.message.split('\n')[0]}`);
    }
  }
  try {
    const prism = require('prism-media');
    const encoder = new prism.opus.Encoder({ channels: 2, rate: 48000, frameSize: 960 });
    encoder.destroy();
    out.push('opus encoder: ok');
  } catch (err) {
    out.push(`opus encoder: ${err.message.split('\n')[0]}`);
  }
  return out;
};
