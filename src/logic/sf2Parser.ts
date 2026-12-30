export interface Sf2Preset {
  index: number;
  name: string;
  presetNumber: number;
  bank: number;
  bagIndex: number;
}

export interface Sf2SampleHeader {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalPitch: number;
  pitchCorrection: number;
  sampleLink: number;
  sampleType: number;
}

export interface Sf2ZoneMapping {
  sampleIndex: number;
  keyLo: number;
  keyHi: number;
  rootKeyOverride: number | null;
  coarseTune: number;
  fineTune: number;
  loopMode: number;
}

export interface ParsedSoundFont {
  name: string;
  presets: Sf2Preset[];
  samples: Sf2SampleHeader[];
  pcmSamples: Float32Array;
  /** Maps preset index -> playable key zones */
  presetZones: Map<number, Sf2ZoneMapping[]>;
}

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function readCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  while (end < limit && bytes[end] !== 0) {
    end++;
  }
  let out = '';
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out.trim();
}

interface BagEntry {
  genIdx: number;
  modIdx: number;
}

interface GenEntry {
  oper: number;
  amount: number;
  uAmount: number;
}

/**
 * Parses a standard RIFF SoundFont 2 (.sf2) binary buffer into preset list,
 * sample headers, keyzone mappings, and normalized Float32 PCM audio data.
 */
export function parseSoundFont2(buffer: ArrayBuffer, fallbackName = 'Custom.sf2'): ParsedSoundFont {
  if (buffer.byteLength < 24) {
    throw new Error('Ungültige SF2-Datei: Datei ist zu klein.');
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const riff = readFourCC(view, 0);
  const sfbk = readFourCC(view, 8);
  if (riff !== 'RIFF' || sfbk !== 'sfbk') {
    throw new Error('Ungültiges Format: Keine gültige RIFF/sfbk SoundFont-2-Datei.');
  }

  let bankName = fallbackName.replace(/\.sf2$/i, '');
  let smplOffset = -1;
  let smplSize = 0;

  let phdrOffset = -1;
  let phdrSize = 0;
  let pbagOffset = -1;
  let pbagSize = 0;
  let pgenOffset = -1;
  let pgenSize = 0;
  let instOffset = -1;
  let instSize = 0;
  let ibagOffset = -1;
  let ibagSize = 0;
  let igenOffset = -1;
  let igenSize = 0;
  let shdrOffset = -1;
  let shdrSize = 0;

  let pos = 12;
  const totalLen = buffer.byteLength;

  while (pos + 8 <= totalLen) {
    const chunkId = readFourCC(view, pos);
    const chunkSize = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;

    if (chunkId === 'LIST' && dataStart + 4 <= totalLen) {
      const listType = readFourCC(view, dataStart);
      let subPos = dataStart + 4;
      const listEnd = Math.min(totalLen, dataStart + chunkSize);

      while (subPos + 8 <= listEnd) {
        const subId = readFourCC(view, subPos);
        const subSize = view.getUint32(subPos + 4, true);
        const subData = subPos + 8;

        if (listType === 'INFO' && subId === 'INAM') {
          const parsedName = readCString(bytes, subData, subSize);
          if (parsedName) bankName = parsedName;
        } else if (listType === 'sdta' && subId === 'smpl') {
          smplOffset = subData;
          smplSize = Math.min(subSize, totalLen - subData);
        } else if (listType === 'pdta') {
          switch (subId) {
            case 'phdr':
              phdrOffset = subData;
              phdrSize = subSize;
              break;
            case 'pbag':
              pbagOffset = subData;
              pbagSize = subSize;
              break;
            case 'pgen':
              pgenOffset = subData;
              pgenSize = subSize;
              break;
            case 'inst':
              instOffset = subData;
              instSize = subSize;
              break;
            case 'ibag':
              ibagOffset = subData;
              ibagSize = subSize;
              break;
            case 'igen':
              igenOffset = subData;
              igenSize = subSize;
              break;
            case 'shdr':
              shdrOffset = subData;
              shdrSize = subSize;
              break;
          }
        }

        subPos = subData + subSize + (subSize & 1);
      }
    }

    pos = dataStart + chunkSize + (chunkSize & 1);
  }

  if (phdrOffset < 0 || phdrSize < 38) {
    throw new Error('Ungültige SF2-Datei: Kein Preset-Header (phdr) gefunden.');
  }

  // Parse phdr (38 bytes each; final entry is EOP sentinel)
  const phdrCount = Math.floor(phdrSize / 38);
  const rawPresets: Sf2Preset[] = [];
  for (let i = 0; i < phdrCount; i++) {
    const off = phdrOffset + i * 38;
    const name = readCString(bytes, off, 20);
    const presetNumber = view.getUint16(off + 20, true);
    const bank = view.getUint16(off + 22, true);
    const bagIndex = view.getUint16(off + 24, true);
    rawPresets.push({ index: i, name, presetNumber, bank, bagIndex });
  }
  const presets = rawPresets.slice(0, Math.max(0, rawPresets.length - 1));

  // Parse shdr (46 bytes each; final entry is EOS sentinel)
  const samples: Sf2SampleHeader[] = [];
  if (shdrOffset >= 0 && shdrSize >= 46) {
    const shdrCount = Math.floor(shdrSize / 46);
    for (let i = 0; i < Math.max(0, shdrCount - 1); i++) {
      const off = shdrOffset + i * 46;
      samples.push({
        name: readCString(bytes, off, 20),
        start: view.getUint32(off + 20, true),
        end: view.getUint32(off + 24, true),
        startLoop: view.getUint32(off + 28, true),
        endLoop: view.getUint32(off + 32, true),
        sampleRate: view.getUint32(off + 36, true) || 44100,
        originalPitch: view.getUint8(off + 40),
        pitchCorrection: view.getInt8(off + 41),
        sampleLink: view.getUint16(off + 42, true),
        sampleType: view.getUint16(off + 44, true),
      });
    }
  }

  // Decode 16-bit signed PCM sample pool to Float32Array
  const sampleCount = smplOffset >= 0 ? Math.floor(smplSize / 2) : 0;
  const pcmSamples = new Float32Array(sampleCount);
  if (smplOffset >= 0) {
    for (let i = 0; i < sampleCount; i++) {
      pcmSamples[i] = view.getInt16(smplOffset + i * 2, true) / 32768;
    }
  }

  const readBags = (off: number, size: number): BagEntry[] => {
    if (off < 0) return [];
    const count = Math.floor(size / 4);
    const list: BagEntry[] = [];
    for (let i = 0; i < count; i++) {
      list.push({
        genIdx: view.getUint16(off + i * 4, true),
        modIdx: view.getUint16(off + i * 4 + 2, true),
      });
    }
    return list;
  };

  const readGens = (off: number, size: number): GenEntry[] => {
    if (off < 0) return [];
    const count = Math.floor(size / 4);
    const list: GenEntry[] = [];
    for (let i = 0; i < count; i++) {
      list.push({
        oper: view.getUint16(off + i * 4, true),
        amount: view.getInt16(off + i * 4 + 2, true),
        uAmount: view.getUint16(off + i * 4 + 2, true),
      });
    }
    return list;
  };

  const pbag = readBags(pbagOffset, pbagSize);
  const pgen = readGens(pgenOffset, pgenSize);
  const ibag = readBags(ibagOffset, ibagSize);
  const igen = readGens(igenOffset, igenSize);

  const instBagStarts: number[] = [];
  if (instOffset >= 0) {
    const instCount = Math.floor(instSize / 22);
    for (let i = 0; i < instCount; i++) {
      instBagStarts.push(view.getUint16(instOffset + i * 22 + 20, true));
    }
  }

  const presetZones = new Map<number, Sf2ZoneMapping[]>();

  for (let p = 0; p < presets.length; p++) {
    const bagStart = rawPresets[p].bagIndex;
    const bagEnd = rawPresets[p + 1]?.bagIndex ?? pbag.length;
    const zones: Sf2ZoneMapping[] = [];

    for (let b = bagStart; b < bagEnd && b < pbag.length; b++) {
      const gStart = pbag[b].genIdx;
      const gEnd = pbag[b + 1]?.genIdx ?? pgen.length;
      let instIndex = -1;
      let pKeyLo = 0;
      let pKeyHi = 127;

      for (let g = gStart; g < gEnd && g < pgen.length; g++) {
        const gen = pgen[g];
        if (gen.oper === 43) {
          pKeyLo = gen.uAmount & 0xff;
          pKeyHi = (gen.uAmount >> 8) & 0xff;
        } else if (gen.oper === 41) {
          instIndex = gen.uAmount;
        }
      }

      if (instIndex >= 0 && instIndex + 1 < instBagStarts.length) {
        const iBagStart = instBagStarts[instIndex];
        const iBagEnd = instBagStarts[instIndex + 1];
        for (let ib = iBagStart; ib < iBagEnd && ib < ibag.length; ib++) {
          const igStart = ibag[ib].genIdx;
          const igEnd = ibag[ib + 1]?.genIdx ?? igen.length;
          let sampleIndex = -1;
          let keyLo = pKeyLo;
          let keyHi = pKeyHi;
          let rootKeyOverride: number | null = null;
          let coarseTune = 0;
          let fineTune = 0;
          let loopMode = 0;

          for (let ig = igStart; ig < igEnd && ig < igen.length; ig++) {
            const gen = igen[ig];
            if (gen.oper === 43) {
              keyLo = Math.max(keyLo, gen.uAmount & 0xff);
              keyHi = Math.min(keyHi, (gen.uAmount >> 8) & 0xff);
            } else if (gen.oper === 51) {
              coarseTune = gen.amount;
            } else if (gen.oper === 52) {
              fineTune = gen.amount;
            } else if (gen.oper === 53) {
              sampleIndex = gen.uAmount;
            } else if (gen.oper === 54) {
              loopMode = gen.uAmount;
            } else if (gen.oper === 58) {
              rootKeyOverride = gen.amount;
            }
          }

          if (sampleIndex >= 0 && sampleIndex < samples.length) {
            zones.push({
              sampleIndex,
              keyLo,
              keyHi,
              rootKeyOverride,
              coarseTune,
              fineTune,
              loopMode,
            });
          }
        }
      }
    }

    // Fallback: if preset has no parsed instrument zones but samples exist, map sample 0
    if (zones.length === 0 && samples.length > 0) {
      zones.push({
        sampleIndex: Math.min(p, samples.length - 1),
        keyLo: 0,
        keyHi: 127,
        rootKeyOverride: null,
        coarseTune: 0,
        fineTune: 0,
        loopMode: 0,
      });
    }

    presetZones.set(p, zones);
  }

  return {
    name: bankName,
    presets,
    samples,
    pcmSamples,
    presetZones,
  };
}
