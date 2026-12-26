const WINDOW_SECONDS = 0.05;
const SEARCH_SECONDS = 8;
const MIN_GAP_SECONDS = 0.2;
const MIN_LOGO_SECONDS = 0.15;
const MAX_LOGO_SECONDS = 1.5;
const MAX_LOGO_DISTANCE_FROM_END = 3;

export interface TrailingAudioLogo {
  start: number;
  end: number;
  duration: number;
}

function correlateStereo(
  channels: Float32Array[],
  start: number,
  end: number,
): number {
  if (channels.length < 2) return 1;
  const left = channels[0];
  const right = channels[1];
  let leftSum = 0;
  let rightSum = 0;
  let product = 0;
  for (let index = start; index < end; index += 1) {
    const l = left[index];
    const r = right[index];
    leftSum += l * l;
    rightSum += r * r;
    product += l * r;
  }
  if (leftSum === 0 || rightSum === 0) return 0;
  return product / Math.sqrt(leftSum * rightSum);
}

export function detectTrailingAudioLogo({
  channels,
  sampleRate,
  duration,
  referenceRms,
  rmsEnvelope,
}: {
  channels: Float32Array[];
  sampleRate: number;
  duration: number;
  referenceRms: number;
  rmsEnvelope?: number[] | Float32Array;
}): TrailingAudioLogo | null {
  if (channels.length === 0 || channels[0].length === 0 || duration < 4) return null;
  const frameCount = Math.ceil(duration / WINDOW_SECONDS);
  const searchStart = Math.max(0, Math.floor((duration - SEARCH_SECONDS) / WINDOW_SECONDS));
  const rms = rmsEnvelope ?? new Float32Array(frameCount);
  if (!rmsEnvelope) {
    const samplesPerFrame = Math.round(WINDOW_SECONDS * sampleRate);
    for (let frame = searchStart; frame < frameCount; frame += 1) {
      const start = frame * samplesPerFrame;
      const end = Math.min(channels[0].length, start + samplesPerFrame);
      let energy = 0;
      for (let index = start; index < end; index += 1) {
        const sample = channels[0][index];
        energy += sample * sample;
      }
      rms[frame] = Math.sqrt(energy / Math.max(1, end - start));
    }
  }

  const silenceThreshold = Math.min(
    0.00035,
    Math.max(0.00003, referenceRms * 0.001),
  );
  let lastSound = frameCount - 1;
  while (lastSound >= searchStart && rms[lastSound] <= silenceThreshold) lastSound -= 1;
  if (lastSound < searchStart) return null;

  let logoStart = lastSound;
  while (logoStart > searchStart && rms[logoStart - 1] > silenceThreshold) logoStart -= 1;
  const start = logoStart * WINDOW_SECONDS;
  const end = Math.min(duration, (lastSound + 1) * WINDOW_SECONDS);
  const logoDuration = end - start;
  if (logoDuration < MIN_LOGO_SECONDS || logoDuration > MAX_LOGO_SECONDS) return null;
  if (duration - start > MAX_LOGO_DISTANCE_FROM_END) return null;

  let gapStart = logoStart;
  while (gapStart > 0 && rms[gapStart - 1] <= silenceThreshold) gapStart -= 1;
  const gapSeconds = (logoStart - gapStart) * WINDOW_SECONDS;
  if (gapSeconds < MIN_GAP_SECONDS || gapStart * WINDOW_SECONDS < 2) return null;

  const previousMusicStart = Math.max(0, gapStart - Math.round(5 / WINDOW_SECONDS));
  let hasPreviousMusic = false;
  for (let frame = previousMusicStart; frame < gapStart; frame += 1) {
    if (rms[frame] > Math.max(0.001, referenceRms * 0.02)) {
      hasPreviousMusic = true;
      break;
    }
  }
  if (!hasPreviousMusic) return null;

  let peakLogoRms = 0;
  for (let frame = logoStart; frame <= lastSound; frame += 1) {
    peakLogoRms = Math.max(peakLogoRms, rms[frame]);
  }
  if (peakLogoRms < Math.max(0.001, referenceRms * 0.02)) return null;

  const sampleStart = Math.min(channels[0].length, Math.floor(start * sampleRate));
  const sampleEnd = Math.min(channels[0].length, Math.ceil(end * sampleRate));
  if (correlateStereo(channels, sampleStart, sampleEnd) < 0.985) return null;

  return { start, end, duration: logoDuration };
}
