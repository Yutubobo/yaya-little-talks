export interface AudioFeatures {
  rms: number;
  spectralCentroidHz: number;
  cryBandRatio: number;
}

export interface CryDetectionModel {
  observe(features: AudioFeatures, at: number): boolean;
  reset(): void;
}

export function extractAudioFeatures(timeDomain: Float32Array, frequencies: Uint8Array, sampleRate: number): AudioFeatures {
  let squares = 0;
  for (const sample of timeDomain) squares += sample * sample;
  const rms = timeDomain.length ? Math.sqrt(squares / timeDomain.length) : 0;
  const binHz = frequencies.length ? sampleRate / (frequencies.length * 2) : 0;
  let total = 0;
  let weighted = 0;
  let cryBand = 0;
  frequencies.forEach((magnitude, index) => {
    const hz = index * binHz;
    total += magnitude;
    weighted += magnitude * hz;
    if (hz >= 250 && hz <= 4000) cryBand += magnitude;
  });
  return {
    rms,
    spectralCentroidHz: total ? weighted / total : 0,
    cryBandRatio: total ? cryBand / total : 0,
  };
}

export class LocalCryDetector implements CryDetectionModel {
  private matches: number[] = [];

  observe(features: AudioFeatures, at: number) {
    const matched = features.rms >= 0.025
      && features.spectralCentroidHz >= 250
      && features.spectralCentroidHz <= 3800
      && features.cryBandRatio >= 0.45;
    this.matches = this.matches.filter((time) => at - time <= 700);
    if (matched) this.matches.push(at);
    if (this.matches.length < 4 || at - this.matches[0] < 250) return false;
    this.reset();
    return true;
  }

  reset() {
    this.matches = [];
  }
}
