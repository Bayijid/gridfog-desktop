const fs = require('fs');
const path = require('path');

function createChimeWav(filename) {
  const sampleRate = 44100;
  const duration = 0.65;
  const numSamples = Math.floor(sampleRate * duration);
  const numChannels = 1;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;

  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);

  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bytesPerSample * 8, 34);

  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;

    if (t >= 0 && t < 0.4) {
      const decay1 = Math.exp(-t * 10);
      sample += Math.sin(2 * Math.PI * 880 * t) * decay1 * 0.45;
      sample += Math.sin(2 * Math.PI * 1760 * t) * decay1 * 0.15;
    }

    if (t >= 0.08) {
      const t2 = t - 0.08;
      const decay2 = Math.exp(-t2 * 8);
      sample += Math.sin(2 * Math.PI * 1318.5 * t2) * decay2 * 0.55;
      sample += Math.sin(2 * Math.PI * 2637 * t2) * decay2 * 0.2;
    }

    if (t >= 0.16) {
      const t3 = t - 0.16;
      const decay3 = Math.exp(-t3 * 9);
      sample += Math.sin(2 * Math.PI * 1760 * t3) * decay3 * 0.4;
    }

    const masterEnv = Math.min(1, t * 50) * Math.max(0, 1 - (t / duration) ** 2);
    sample = sample * masterEnv;

    sample = Math.max(-1, Math.min(1, sample));
    const intSample = Math.floor(sample * 32767);
    buffer.writeInt16LE(intSample, 44 + i * 2);
  }

  const outDir = path.dirname(filename);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  fs.writeFileSync(filename, buffer);
  console.log(`Generated chime: ${filename} (${buffer.length} bytes)`);
}

createChimeWav(path.join(__dirname, 'chime.wav'));
