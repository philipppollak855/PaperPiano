import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FolderOpen,
  Hand,
  Lock,
  Mic,
  MicOff,
  RotateCcw,
  Unlock,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import {
  BrowserMicMonitor,
  DEFAULT_GM_PRESETS,
  DYNAMICS_PROFILES,
  WebSoundFontEngine,
  type DynamicsProfile,
  type InstrumentPreset,
} from './audio/WebSoundFontEngine';
import {
  DEFAULT_NORMALIZED_QUAD,
  isValidConvexQuad,
  type QuadCorners,
} from './logic/homography';
import {
  formatActiveNotes,
  getKeyboardSpec,
  type KeyboardSize,
} from './logic/keyboardGeometry';
import { HybridTapDetector, type FingertipSample } from './logic/tapDetector';
import { buildZipArchive } from './logic/zipBuilder';
import { ANDROID_PROJECT_FILES } from './data/androidProjectFiles';
import {
  deleteStoredSoundFont,
  getLastActiveSoundFontId,
  listStoredSoundFonts,
  loadStoredSoundFont,
  saveSoundFontToLibrary,
  setLastActiveSoundFontId,
  type StoredSoundFontMeta,
} from './audio/soundFontStorage';
import {
  LiveCameraStage,
  type VisualFingertip,
} from './components/LiveCameraStage';
import { PrintableTemplateView } from './components/PrintableTemplateView';
import { AndroidProjectExplorer } from './components/AndroidProjectExplorer';
import { SoundFontLibraryModal } from './components/SoundFontLibraryModal';
import { PartnerVisualizerView } from './components/PartnerVisualizerView';
import type { CuratedSoundFont } from './data/soundFontCatalog';
import {
  parsePartnerMessage,
  type PartnerMessage,
} from './logic/partnerVisualizer';
import {
  PartnerWssRelayClient,
  generatePairingCode,
  type RelayConnectionState,
} from './logic/partnerRelay';

type AppTab = 'hud' | 'partner' | 'template' | 'android';
type UiDesignId = 'atelier-light' | 'midnight-glass' | 'concert-warm' | 'classic-studio';

const KEYBOARD_SIZE_STORAGE_KEY = 'paperpiano_keyboard_size';
const UI_DESIGNS: Record<UiDesignId, string> = {
  'atelier-light': 'Atelier · Hell',
  'midnight-glass': 'Midnight · Glas',
  'concert-warm': 'Konzert · Holz & Gold',
  'classic-studio': 'Klassisch · Studio',
};

const APP_TABS: Record<AppTab, string> = {
  hud: 'Live',
  partner: 'Visualizer',
  template: 'Druckvorlage',
  android: 'Android',
};

// Computer keyboard -> MIDI mapping (C4 = 60 .. C5 = 72)
const KEY_TO_SEMITONE: Record<string, number> = {
  a: 0, w: 1, x: 2, e: 3, d: 4, c: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14,
};

// Demo chord progression for simulated 10-fingertip MediaPipe tracking (C - G - Am - F)
const DEMO_CHORDS: readonly (readonly number[])[] = [
  [48, 55, 60, 64, 67], // C3 + G3 + C4 + E4 + G4
  [43, 50, 59, 62, 67], // G2 + D3 + B3 + D4 + G4
  [45, 52, 60, 64, 69], // A2 + E3 + C4 + E4 + A4
  [41, 48, 60, 65, 69], // F2 + C3 + C4 + F4 + A4
];

function midiToCenterUV(midi: number, size: KeyboardSize): { u: number; v: number } | null {
  const { keys, midiMin } = getKeyboardSpec(size);
  const key = keys[midi - midiMin];
  if (!key) return null;
  return { u: (key.u0 + key.u1) / 2, v: key.isBlack ? 0.34 : 0.8 };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    if (typeof window !== 'undefined') {
      const modeParam = new URLSearchParams(window.location.search).get('mode');
      if (modeParam === 'partner') return 'partner';
    }
    return 'hud';
  });
  const [pcAudioEnabled, setPcAudioEnabled] = useState<boolean>(true);
  const [uiDesign, setUiDesign] = useState<UiDesignId>(() => {
    try {
      const saved = localStorage.getItem('paperpiano_ui_design');
      if (saved && Object.hasOwn(UI_DESIGNS, saved)) return saved as UiDesignId;
    } catch {
      // Storage can be unavailable.
    }
    return 'atelier-light';
  });
  const appRef = useRef<HTMLDivElement>(null);
  const [keyboardSize, setKeyboardSize] = useState<KeyboardSize>(() => {
    try {
      return localStorage.getItem(KEYBOARD_SIZE_STORAGE_KEY) === '88' ? 88 : 61;
    } catch {
      return 61;
    }
  });

  // Audio & Instrument state
  const audioRef = useRef<WebSoundFontEngine | null>(null);
  if (!audioRef.current) {
    audioRef.current = new WebSoundFontEngine();
  }
  const tapDetectorRef = useRef<HybridTapDetector | null>(null);
  if (!tapDetectorRef.current) {
    tapDetectorRef.current = new HybridTapDetector({ sensitivity: 0.65, debounceMs: 40, keyboardSize });
  }
  const micMonitorRef = useRef<BrowserMicMonitor | null>(null);

  const [presets, setPresets] = useState<InstrumentPreset[]>([...DEFAULT_GM_PRESETS]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(DEFAULT_GM_PRESETS[0].id);
  const [loadedSf2Name, setLoadedSf2Name] = useState<string | null>(null);
  const [storedBanks, setStoredBanks] = useState<StoredSoundFontMeta[]>([]);
  const [activeBankId, setActiveBankId] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState<boolean>(false);
  const [libraryUploading, setLibraryUploading] = useState<boolean>(false);
  const [downloadingCatalogId, setDownloadingCatalogId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Vision & Calibration state
  const [cameraMode, setCameraMode] = useState<'studio' | 'webcam'>('studio');
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [ultraWideZoom, setUltraWideZoom] = useState<boolean>(true);
  const [focusAeLocked, setFocusAeLocked] = useState<boolean>(false);
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [quadCorners, setQuadCorners] = useState<QuadCorners>(() => {
    try {
      const saved = localStorage.getItem('paperpiano_quad_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length === 4 &&
            parsed.every((point) => point && typeof point.x === 'number' && typeof point.y === 'number') &&
            isValidConvexQuad(parsed as unknown as QuadCorners)) {
          return [parsed[0], parsed[1], parsed[2], parsed[3]] as QuadCorners;
        }
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_NORMALIZED_QUAD;
  });
  const [demoHandsActive, setDemoHandsActive] = useState<boolean>(false);

  // Trigger & Synth controls
  const [micTriggerEnabled, setMicTriggerEnabled] = useState<boolean>(false);
  const [micPeakLevel, setMicPeakLevel] = useState<number>(0);
  const [sustainEnabled, setSustainEnabled] = useState<boolean>(false);
  const [sensitivity, setSensitivity] = useState<number>(0.65);
  const [masterVolume, setMasterVolume] = useState<number>(0.8);
  const [dynamicsProfile, setDynamicsProfile] = useState<DynamicsProfile>('natural');
  const [midiExpression, setMidiExpression] = useState(true);
  const [reverbMix, setReverbMix] = useState<number>(0.2);

  // Live telemetry readouts (explicitly requested in Module E)
  const [fps, setFps] = useState<number>(60);
  const [latencyMs, setLatencyMs] = useState<number>(8.0);
  const [activeNotes, setActiveNotes] = useState<Set<number>>(() => new Set());
  const [fingertips, setFingertips] = useState<VisualFingertip[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pointerNotesRef = useRef<Map<number, number>>(new Map());
  const keyboardHeldRef = useRef<Map<string, number>>(new Map());
  const sustainRef = useRef<boolean>(false);
  sustainRef.current = sustainEnabled;
  const partnerChannelRef = useRef<BroadcastChannel | null>(null);
  const partnerIncomingHandlerRef = useRef<((msg: PartnerMessage) => void) | null>(null);
  const hudRelayRef = useRef<PartnerWssRelayClient | null>(null);
  const [hudPairingCode, setHudPairingCode] = useState<string>('');
  const [hudRelayState, setHudRelayState] = useState<RelayConnectionState>('idle');

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('paperpiano_partner_v1');
    partnerChannelRef.current = ch;
    ch.onmessage = (ev: MessageEvent) => {
      const parsed = parsePartnerMessage(ev.data);
      if (parsed && partnerIncomingHandlerRef.current) {
        partnerIncomingHandlerRef.current(parsed);
      }
    };
    return () => {
      ch.close();
      partnerChannelRef.current = null;
      hudRelayRef.current?.disconnect();
      hudRelayRef.current = null;
    };
  }, []);

  const broadcastPartnerEvent = useCallback((msg: PartnerMessage) => {
    try {
      partnerChannelRef.current?.postMessage(msg);
    } catch {
      // Ignore BroadcastChannel postMessage errors if closed
    }
    hudRelayRef.current?.sendMidi(msg);
  }, []);

  const handleToggleHudPairingCode = useCallback(() => {
    if (hudRelayState !== 'idle' && hudRelayState !== 'error') {
      hudRelayRef.current?.disconnect();
      hudRelayRef.current = null;
      setHudRelayState('idle');
      setHudPairingCode('');
      return;
    }
    const code = generatePairingCode();
    setHudPairingCode(code);
    const client = new PartnerWssRelayClient('web_hud', {
      onStateChange: (next) => {
        setHudRelayState(next);
      },
      onMidiMessage: () => {
        // HUD acts as sender
      },
    });
    hudRelayRef.current = client;
    client.connect(code);
  }, [hudRelayState]);

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, 3600);
  }, []);

  const triggerNoteOn = useCallback(
    (midi: number, velocity = 0.8) => {
      audioRef.current?.noteOn(midi, velocity);
      broadcastPartnerEvent({ type: 'noteOn', midi, velocity, timestampMs: Date.now() });
      setLatencyMs(audioRef.current?.getLatencyMs() ?? 8.0);
      setActiveNotes((prev) => {
        if (prev.has(midi)) return prev;
        const next = new Set(prev);
        next.add(midi);
        return next;
      });
    },
    [broadcastPartnerEvent]
  );

  const triggerNoteOff = useCallback(
    (midi: number) => {
      audioRef.current?.noteOff(midi);
      broadcastPartnerEvent({ type: 'noteOff', midi, timestampMs: Date.now() });
      if (!sustainRef.current) {
        setActiveNotes((prev) => {
          if (!prev.has(midi)) return prev;
          const next = new Set(prev);
          next.delete(midi);
          return next;
        });
      }
    },
    [broadcastPartnerEvent]
  );

  const handlePartnerPlayNote = useCallback((midi: number, velocity: number) => {
    audioRef.current?.noteOn(midi, velocity);
  }, []);

  const handlePartnerStopNote = useCallback((midi: number) => {
    audioRef.current?.noteOff(midi);
  }, []);

  const handleSetRemoteSustain = useCallback((enabled: boolean) => {
    setSustainEnabled(enabled);
    audioRef.current?.setSustain(enabled);
  }, []);

  const handlePointerNoteOn = useCallback(
    (pointerId: number, midi: number, velocity: number) => {
      pointerNotesRef.current.set(pointerId, midi);
      triggerNoteOn(midi, velocity);
    },
    [triggerNoteOn]
  );

  const handlePointerNoteOff = useCallback(
    (pointerId: number) => {
      const midi = pointerNotesRef.current.get(pointerId);
      if (midi !== undefined) {
        pointerNotesRef.current.delete(pointerId);
        triggerNoteOff(midi);
      }
    },
    [triggerNoteOff]
  );

  useEffect(() => {
    try {
      localStorage.setItem('paperpiano_ui_design', uiDesign);
    } catch {
      // The active design doesn't require storage.
    }
  }, [uiDesign]);

  const handleKeyboardSizeChange = (size: KeyboardSize) => {
    setKeyboardSize(size);
    try {
      localStorage.setItem(KEYBOARD_SIZE_STORAGE_KEY, String(size));
    } catch {
      // The app still works when storage is unavailable.
    }
  };

  useEffect(() => {
    const syncKeyboardSize = (event: StorageEvent) => {
      if (event.key === KEYBOARD_SIZE_STORAGE_KEY && event.storageArea === window.localStorage) {
        setKeyboardSize(event.newValue === '88' ? 88 : 61);
      }
    };
    window.addEventListener('storage', syncKeyboardSize);
    return () => window.removeEventListener('storage', syncKeyboardSize);
  }, []);

  useEffect(() => {
    const detector = tapDetectorRef.current;
    if (detector?.getConfig().keyboardSize === keyboardSize) return;
    for (const event of detector?.updateConfig({ keyboardSize }) ?? []) triggerNoteOff(event.midi);
    for (const pointerId of pointerNotesRef.current.keys()) handlePointerNoteOff(pointerId);
  }, [keyboardSize, handlePointerNoteOff, triggerNoteOff]);

  // Sync preset, volume, reverb, sustain, sensitivity
  const handleSelectPreset = (id: string) => {
    setSelectedPresetId(id);
    audioRef.current?.setSelectedPreset(id);
  };

  const handleToggleSustain = useCallback(() => {
    setSustainEnabled((prev) => {
      const next = !prev;
      broadcastPartnerEvent({ type: 'sustain', enabled: next });
      const releasedByAudio = audioRef.current?.setSustain(next) ?? [];
      const releasedByTap = tapDetectorRef.current?.updateConfig({ sustainEnabled: next }) ?? [];
      if (!next) {
        const toRemove = new Set<number>([
          ...releasedByAudio,
          ...releasedByTap.filter((e) => e.type === 'noteOff').map((e) => e.midi),
        ]);
        if (toRemove.size > 0) {
          setActiveNotes((curr) => {
            const copy = new Set(curr);
            for (const m of toRemove) copy.delete(m);
            return copy;
          });
        }
      }
      return next;
    });
  }, [broadcastPartnerEvent]);

  const handleSensitivityChange = (val: number) => {
    setSensitivity(val);
    tapDetectorRef.current?.updateConfig({ sensitivity: val });
  };

  const handleVolumeChange = (val: number) => {
    setMasterVolume(val);
  };

  const handleTogglePcAudio = () => setPcAudioEnabled((enabled) => !enabled);

  useEffect(() => {
    audioRef.current?.setMasterVolume(pcAudioEnabled ? masterVolume : 0);
  }, [masterVolume, pcAudioEnabled]);

  const handleReverbChange = (val: number) => {
    setReverbMix(val);
    audioRef.current?.setReverbMix(val);
  };

  const handleDynamicsChange = (profile: DynamicsProfile) => {
    setDynamicsProfile(profile);
    audioRef.current?.setDynamicsProfile(profile);
  };

  const dynamicsControl = (
    <label className="inline-flex items-center gap-2 text-xs">
      Dynamik
      <select className="studio-chip" value={dynamicsProfile} onChange={(event) => handleDynamicsChange(event.target.value as DynamicsProfile)}>
        {Object.entries(DYNAMICS_PROFILES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  );

  const handleToggleLock = () => {
    setIsLocked((prev) => {
      const next = !prev;
      setFocusAeLocked(next);
      return next;
    });
  };

  const handleQuadCornersChange = useCallback((next: QuadCorners) => {
    setQuadCorners(next);
    try {
      localStorage.setItem('paperpiano_quad_v1', JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const handleAutoArucoReset = () => {
    setIsLocked(false);
    setQuadCorners(DEFAULT_NORMALIZED_QUAD);
    try {
      localStorage.removeItem('paperpiano_quad_v1');
    } catch {
      // ignore
    }
    showNotice('ArUco-Marker IDs 0–3 zurückgesetzt (3×3 Homography aktualisiert).');
  };

  // Keep screen awake (prevent lock screen) via Screen Wake Lock API
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock && document.visibilityState === 'visible') {
          wakeLock = await nav.wakeLock.request('screen');
        }
      } catch {
        // Wake Lock not supported or denied in iframe
      }
    };
    void requestWakeLock();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void requestWakeLock();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void wakeLock?.release();
    };
  }, []);

  // Start or automatically reload live camera stream for a specific deviceId
  const startCameraStream = useCallback(
    async (deviceId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        showNotice('Kamera-API im Browser nicht verfügbar — Studio-Simulation bleibt aktiv.');
        return false;
      }

      // Cleanly stop previous tracks before reopening so the feed always reloads immediately
      if (camStreamRef.current) {
        camStreamRef.current.getTracks().forEach((t) => t.stop());
        camStreamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }

      const videoConstraints: MediaTrackConstraints = deviceId
        ? {
            deviceId: { exact: deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          }
        : {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 60 },
          };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        camStreamRef.current = stream;

        const activeTrack = stream.getVideoTracks()[0];
        const activeId = activeTrack?.getSettings()?.deviceId ?? deviceId ?? '';
        if (activeId) setSelectedCameraId(activeId);

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (navigator.mediaDevices.enumerateDevices) {
          const all = await navigator.mediaDevices.enumerateDevices();
          const cams = all.filter((d) => d.kind === 'videoinput');
          setVideoDevices(cams);
        }

        setCameraMode('webcam');
        return true;
      } catch {
        // Fallback without exact deviceId if a sensor rejects constraints
        if (deviceId) {
          return startCameraStream(undefined);
        }
        showNotice('Kein Kamerazugriff erteilt — Studio-Simulation mit gedruckter A3-Klaviatur aktiv.');
        setCameraMode('studio');
        return false;
      }
    },
    [showNotice]
  );

  // Toggle live webcam
  const handleToggleCamera = async () => {
    if (cameraMode === 'webcam') {
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setCameraMode('studio');
      return;
    }

    const ok = await startCameraStream(selectedCameraId || undefined);
    if (ok) {
      showNotice('Kamera aktiv · Ziehe die 4 Eckpunkte auf deine ausgedruckten ArUco-Marker.');
    }
  };

  // Switch camera lens & immediately reload the live camera stream
  const handleSelectCameraDevice = async (deviceId: string) => {
    setSelectedCameraId(deviceId);
    if (cameraMode === 'webcam') {
      const ok = await startCameraStream(deviceId);
      if (ok) {
        const label = videoDevices.find((d) => d.deviceId === deviceId)?.label || 'Linse';
        showNotice(`Kamerabild neu geladen (${label}).`);
      }
    }
  };

  // Toggle microphone acoustic tap trigger
  const handleToggleMic = async () => {
    if (micTriggerEnabled) {
      micMonitorRef.current?.stop();
      setMicTriggerEnabled(false);
      setMicPeakLevel(0);
      tapDetectorRef.current?.updateConfig({ micTriggerEnabled: false });
      return;
    }

    try {
      if (!micMonitorRef.current) micMonitorRef.current = new BrowserMicMonitor();
      await micMonitorRef.current.start();
      setMicTriggerEnabled(true);
      tapDetectorRef.current?.updateConfig({ micTriggerEnabled: true });
      showNotice('Mikro-Trigger aktiv · Tisch-Taps liefern präzises Note-On-Timing.');
    } catch {
      // Allow toggling hybrid mode even without physical mic hardware in sandbox
      setMicTriggerEnabled(true);
      tapDetectorRef.current?.updateConfig({ micTriggerEnabled: true });
      showNotice('Mikro-Trigger (Hybrid-Modus) aktiviert.');
    }
  };

  // Poll microphone peak meter when enabled
  useEffect(() => {
    if (!micTriggerEnabled) return;
    const id = window.setInterval(() => {
      const peak = micMonitorRef.current?.samplePeak() ?? 0;
      setMicPeakLevel(peak);
    }, 60);
    return () => window.clearInterval(id);
  }, [micTriggerEnabled]);

  // Cleanup media streams on unmount
  useEffect(() => {
    return () => {
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      micMonitorRef.current?.stop();
      audioRef.current?.allNotesOff();
    };
  }, []);

  // Auto-load saved offline SoundFont library & restore last active bank on startup
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const banks = await listStoredSoundFonts();
      if (cancelled) return;
      setStoredBanks(banks);
      const lastId = getLastActiveSoundFontId();
      if (lastId && banks.some((b) => b.id === lastId)) {
        const rec = await loadStoredSoundFont(lastId);
        if (!cancelled && rec && audioRef.current) {
          try {
            const { bankName, presets: loadedPresets } = audioRef.current.loadSoundFontBuffer(
              rec.buffer,
              rec.fileName
            );
            setPresets([...loadedPresets]);
            setLoadedSf2Name(bankName);
            setActiveBankId(rec.id);
            if (loadedPresets.length > 0) setSelectedPresetId(loadedPresets[0].id);
          } catch {
            // fallback to built-in GM engine if stored buffer is corrupted
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Real .sf2 SoundFont import & permanent IndexedDB persistence
  const handleStoreAndLoadSf2Files = useCallback(
    async (files: FileList | File[]) => {
      if (!audioRef.current) return;
      setLibraryUploading(true);
      setLibraryError(null);
      try {
        let lastLoaded: { id: string; bankName: string; presets: InstrumentPreset[] } | null = null;
        for (const file of Array.from(files)) {
          const { bankName, presets: loadedPresets, buffer } = await audioRef.current.loadSoundFontFile(file);
          const sf2Count = loadedPresets.filter((p) => p.isSf2).length;
          const id = `${file.name}-${file.size}`;
          await saveSoundFontToLibrary({
            id,
            name: bankName,
            fileName: file.name,
            sizeBytes: file.size,
            presetCount: sf2Count,
            savedAt: Date.now(),
            buffer,
          });
          lastLoaded = { id, bankName, presets: loadedPresets };
        }
        const updated = await listStoredSoundFonts();
        setStoredBanks(updated);
        if (lastLoaded) {
          setPresets([...lastLoaded.presets]);
          setLoadedSf2Name(lastLoaded.bankName);
          setActiveBankId(lastLoaded.id);
          setLastActiveSoundFontId(lastLoaded.id);
          if (lastLoaded.presets.length > 0) {
            setSelectedPresetId(lastLoaded.presets[0].id);
          }
          const sf2Count = lastLoaded.presets.filter((p) => p.isSf2).length;
          showNotice(`„${lastLoaded.bankName}“ dauerhaft offline gespeichert (${sf2Count} Presets).`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fehler beim Speichern der .sf2-Datei.';
        setLibraryError(msg);
        showNotice(msg);
      } finally {
        setLibraryUploading(false);
      }
    },
    [showNotice]
  );

  const handleSelectStoredBank = useCallback(
    async (id: string | null) => {
      if (!audioRef.current) return;
      if (id === null) {
        const defaults = audioRef.current.unloadSoundFont();
        setPresets([...defaults]);
        setSelectedPresetId(defaults[0].id);
        setLoadedSf2Name(null);
        setActiveBankId(null);
        setLastActiveSoundFontId(null);
        showNotice('Integrierte GM-Engine aktiviert.');
        return;
      }
      const rec = await loadStoredSoundFont(id);
      if (!rec) return;
      const { bankName, presets: loadedPresets } = audioRef.current.loadSoundFontBuffer(
        rec.buffer,
        rec.fileName
      );
      setPresets([...loadedPresets]);
      setLoadedSf2Name(bankName);
      setActiveBankId(rec.id);
      setLastActiveSoundFontId(rec.id);
      if (loadedPresets.length > 0) setSelectedPresetId(loadedPresets[0].id);
      showNotice(`SoundFont „${bankName}“ aktiviert.`);
    },
    [showNotice]
  );

  const handleDeleteStoredBank = useCallback(
    async (id: string) => {
      await deleteStoredSoundFont(id);
      const updated = await listStoredSoundFonts();
      setStoredBanks(updated);
      if (activeBankId === id && audioRef.current) {
        const defaults = audioRef.current.unloadSoundFont();
        setPresets([...defaults]);
        setSelectedPresetId(defaults[0].id);
        setLoadedSf2Name(null);
        setActiveBankId(null);
      }
      showNotice('SoundFont aus dem lokalen Speicher entfernt.');
    },
    [activeBankId, showNotice]
  );

  const handleDownloadCatalogItem = useCallback(
    async (item: CuratedSoundFont) => {
      if (!item.directSf2Url || !audioRef.current) return;
      setDownloadingCatalogId(item.id);
      setDownloadProgress(0);
      setLibraryError(null);
      try {
        const res = await fetch(item.directSf2Url);
        if (!res.ok) {
          throw new Error(`Download fehlgeschlagen (HTTP ${res.status}). Bitte über „Quelle öffnen“ herunterladen und importieren.`);
        }

        const totalBytes = Number(res.headers.get('content-length') || 0);
        let buffer: ArrayBuffer;

        if (res.body && totalBytes > 0) {
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let received = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              setDownloadProgress(Math.min(1, received / totalBytes));
            }
          }
          const combined = new Uint8Array(received);
          let pos = 0;
          for (const chunk of chunks) {
            combined.set(chunk, pos);
            pos += chunk.byteLength;
          }
          buffer = combined.buffer;
        } else {
          setDownloadProgress(null);
          buffer = await res.arrayBuffer();
        }

        const { bankName, presets: loadedPresets } = audioRef.current.loadSoundFontBuffer(
          buffer,
          item.fileName
        );
        const sf2Count = loadedPresets.filter((p) => p.isSf2).length;
        const recordId = `catalog-${item.id}`;
        await saveSoundFontToLibrary({
          id: recordId,
          name: item.name,
          fileName: item.fileName,
          sizeBytes: buffer.byteLength,
          presetCount: sf2Count,
          savedAt: Date.now(),
          buffer,
        });

        const updated = await listStoredSoundFonts();
        setStoredBanks(updated);
        setPresets([...loadedPresets]);
        setLoadedSf2Name(bankName || item.name);
        setActiveBankId(recordId);
        setLastActiveSoundFontId(recordId);
        if (loadedPresets.length > 0) {
          setSelectedPresetId(loadedPresets[0].id);
        }
        showNotice(`„${item.name}“ geladen & dauerhaft offline gespeichert (${sf2Count} Presets).`);
      } catch (err) {
        const msg =
          err instanceof Error && err.message.includes('HTTP')
            ? err.message
            : `Direkt-Download für ${item.name} wurde vom Mirror/Browser blockiert. Bitte über den Quellen-Link herunterladen und oben über „Eigene .sf2 hochladen“ speichern.`;
        setLibraryError(msg);
      } finally {
        setDownloadingCatalogId(null);
        setDownloadProgress(null);
      }
    },
    [showNotice]
  );

  const handleSf2Upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      await handleStoreAndLoadSf2Files(files);
    }
    e.target.value = '';
  };

  // Computer keyboard playing and studio shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'hud' && activeTab !== 'partner') return;
      if (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable], [role="dialog"]')) return;
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;

      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        handleToggleSustain();
        return;
      }
      if (key === 'f') {
        const transition = document.fullscreenElement ? document.exitFullscreen() : appRef.current?.requestFullscreen?.();
        void transition?.catch(() => showNotice('Vollbild ist in diesem Browser nicht verfügbar.'));
        return;
      }

      const semi = KEY_TO_SEMITONE[key];
      if (semi !== undefined) {
        const midi = 60 + semi;
        keyboardHeldRef.current.set(e.key.toLowerCase(), midi);
        if (activeTab === 'partner' && partnerIncomingHandlerRef.current) {
          partnerIncomingHandlerRef.current({
            type: 'noteOn',
            midi,
            velocity: 0.82,
            timestampMs: Date.now(),
          });
        } else {
          triggerNoteOn(midi, 0.8);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const midi = keyboardHeldRef.current.get(e.key.toLowerCase());
      if (midi !== undefined) {
        keyboardHeldRef.current.delete(e.key.toLowerCase());
        if (activeTab === 'partner' && partnerIncomingHandlerRef.current) {
          partnerIncomingHandlerRef.current({
            type: 'noteOff',
            midi,
            timestampMs: Date.now(),
          });
        } else {
          triggerNoteOff(midi);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [activeTab, handleToggleSustain, showNotice, triggerNoteOn, triggerNoteOff]);

  // Simulated 2-hand MediaPipe landmark playback driven through HybridTapDetector
  useEffect(() => {
    if (!demoHandsActive) {
      setFingertips([]);
      const resetEvents = tapDetectorRef.current?.reset() ?? [];
      for (const ev of resetEvents) {
        if (ev.type === 'noteOff') triggerNoteOff(ev.midi);
      }
      return;
    }

    const fingerLabels = ['L20', 'L8', 'R4', 'R8', 'R16'];
    const startTime = performance.now();

    const interval = window.setInterval(() => {
      const now = performance.now();
      const elapsed = now - startTime;
      const chordPeriodMs = 1500;
      const chordIdx = Math.floor(elapsed / chordPeriodMs) % DEMO_CHORDS.length;
      const phase = (elapsed % chordPeriodMs) / chordPeriodMs;
      const chord = DEMO_CHORDS[chordIdx];

      const samples: FingertipSample[] = [];
      const visualTips: VisualFingertip[] = [];

      chord.forEach((midi, idx) => {
        const center = midiToCenterUV(midi, keyboardSize);
        if (!center) return;
        const { u, v } = center;
        const stagger = idx * 0.04;
        const localPhase = phase - stagger;
        let z = 0.42;
        if (localPhase >= 0.06 && localPhase <= 0.72) {
          z = 0.02; // Resting on paper key
        } else if (localPhase > 0 && localPhase < 0.06) {
          z = 0.42 - (localPhase / 0.06) * 0.4;
        }
        samples.push({ id: idx, u, v, z, timestampMs: now });
        visualTips.push({
          id: idx,
          label: fingerLabels[idx] ?? `F${idx}`,
          u,
          v,
          z,
          pressed: z <= 0.08,
        });
      });

      setFingertips(visualTips);
      const events = tapDetectorRef.current?.processFrame(samples, micPeakLevel) ?? [];
      for (const ev of events) {
        if (ev.type === 'noteOn') triggerNoteOn(ev.midi, ev.velocity);
        else triggerNoteOff(ev.midi);
      }
    }, 33);

    return () => window.clearInterval(interval);
  }, [demoHandsActive, keyboardSize, micPeakLevel, triggerNoteOn, triggerNoteOff]);

  // ZIP export of the complete native Android project
  const handleDownloadAndroidZip = useCallback(() => {
    const zipBytes = buildZipArchive(
      ANDROID_PROJECT_FILES.map((f) => ({
        path: f.path,
        content: f.content,
      }))
    );
    const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'PaperPianoCV-Android-Project.zip';
    a.click();
    URL.revokeObjectURL(url);
    showNotice(`Android-Projekt exportiert (${ANDROID_PROJECT_FILES.length} Dateien inkl. GitHub-Actions-CI).`);
  }, [showNotice]);

  const activeNotesLabel = useMemo(() => formatActiveNotes(activeNotes), [activeNotes]);

  return (
    <div ref={appRef} data-ui-theme={uiDesign} className="studio-app flex h-dvh w-full flex-col overflow-hidden">
      {/* Sleek Modern Studio Header (Brand — Glass Segmented Nav — Primary Action) */}
      <header className="no-print studio-header">
        <div className="flex items-center gap-2.5 shrink-0">
          {/* Geometric miniature piano keys brand emblem */}
          <div
            aria-hidden="true"
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400/20 to-blue-600/25 border border-sky-400/35 shadow-[0_0_16px_rgba(56,189,248,0.18)]"
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4">
              <rect x="2" y="3" width="16" height="14" rx="2" fill="#E2E8F0" />
              <line x1="7.3" y1="3" x2="7.3" y2="17" stroke="#0F172A" strokeWidth="0.9" />
              <line x1="12.7" y1="3" x2="12.7" y2="17" stroke="#0F172A" strokeWidth="0.9" />
              <rect x="5.4" y="3" width="3.2" height="8.5" rx="0.8" fill="#090C12" />
              <rect x="11.2" y="3" width="3.2" height="8.5" rx="0.8" fill="#38BDF8" />
            </svg>
          </div>
          <span className="studio-wordmark">
            PaperPiano <span>CV</span>
          </span>
        </div>

        <nav className="studio-segment studio-nav" aria-label="Hauptnavigation">
          {(Object.keys(APP_TABS) as AppTab[]).map((tab) => (
            <button key={tab} type="button" aria-current={activeTab === tab ? 'page' : undefined} onClick={() => setActiveTab(tab)}>
              {APP_TABS[tab]}
            </button>
          ))}
        </nav>

        <div className="studio-header-actions">
          <div className="studio-segment" role="group" aria-label="Tastenanzahl">
            {([61, 88] as const).map((size) => (
              <button type="button" key={size} aria-pressed={keyboardSize === size} onClick={() => handleKeyboardSizeChange(size)}>
                {size} Tasten
              </button>
            ))}
          </div>
          <label className="studio-design-picker">
            <span className="sr-only">UI-Design</span>
            <select value={uiDesign} onChange={(e) => setUiDesign(e.target.value as UiDesignId)}>
              {Object.entries(UI_DESIGNS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {(activeTab === 'hud' || activeTab === 'partner') && (
            <button type="button" className="studio-chip" title="Audio" aria-label="Audio" aria-pressed={pcAudioEnabled} onClick={handleTogglePcAudio}>
              {pcAudioEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
          )}
          {(activeTab === 'hud' || activeTab === 'partner') && (
            <button type="button" className="studio-chip" title="Sustain (S)" aria-pressed={sustainEnabled} onClick={handleToggleSustain}>
              Sustain
            </button>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'hud' && (
        <main className="flex flex-1 min-h-0 flex-col overflow-hidden">
          <details className="studio-drawer studio-hud-drawer">
            <summary className="studio-chip">Instrument &amp; Kamera</summary>
          <section
            aria-label="Instrumenten- und Tracking-Steuerung"
            className="studio-glass studio-drawer-panel flex flex-wrap items-center gap-2 p-3"
          >
            {/* Instrument dropdown & SF2 Library */}
            <div className="flex items-center gap-1.5 shrink-0">
              <label htmlFor="instrument-select" className="sr-only">
                Instrument wählen
              </label>
              <select
                id="instrument-select"
                value={selectedPresetId}
                onChange={(e) => handleSelectPreset(e.target.value)}
                className="h-8 w-[164px] rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-100 focus:border-sky-400/60 focus:outline-none truncate"
              >
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id} className="bg-[#0B0F1A] text-slate-100">
                    {preset.label}
                  </option>
                ))}
              </select>

              <input
                ref={fileInputRef}
                type="file"
                accept=".sf2"
                onChange={handleSf2Upload}
                className="hidden"
                aria-label="SoundFont-Datei importieren"
              />
              <button
                type="button"
                onClick={() => {
                  setLibraryError(null);
                  setLibraryOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                .sf2 ({storedBanks.length})
              </button>
            </div>

            <div className="h-5 w-px bg-white/[0.08] hidden xl:block shrink-0" aria-hidden="true" />

            {/* Calibration & Camera controls */}
            <button
              type="button"
              onClick={handleToggleLock}
              aria-pressed={isLocked}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                isLocked
                  ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
              }`}
            >
              {isLocked ? (
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {isLocked ? 'Gesperrt' : 'Position sperren'}
            </button>

            <button
              type="button"
              onClick={handleAutoArucoReset}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
              title="ArUco-Marker IDs 0–3 automatisch zurücksetzen"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              ArUco
            </button>

            <button
              type="button"
              onClick={handleToggleCamera}
              aria-pressed={cameraMode === 'webcam'}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                cameraMode === 'webcam'
                  ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
              }`}
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              {cameraMode === 'webcam' ? 'Kamera' : 'Webcam'}
            </button>

            {cameraMode === 'webcam' && videoDevices.length > 1 && (
              <select
                aria-label="Kameralinse wählen"
                value={selectedCameraId}
                onChange={(e) => void handleSelectCameraDevice(e.target.value)}
                className="h-8 max-w-[140px] rounded-lg border border-sky-400/35 bg-white/[0.05] px-2 text-xs text-sky-100 focus:border-sky-400 focus:outline-none truncate"
              >
                {videoDevices.map((dev, idx) => (
                  <option key={dev.deviceId} value={dev.deviceId} className="bg-[#0B0F1A] text-slate-100">
                    {dev.label || `Linse ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setUltraWideZoom((v) => !v)}
              aria-pressed={ultraWideZoom}
              className={`h-8 rounded-lg border px-2 font-mono text-xs transition-all whitespace-nowrap shrink-0 ${
                ultraWideZoom
                  ? 'border-sky-400/45 bg-sky-400/12 text-sky-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
              }`}
            >
              {ultraWideZoom ? '0.5x' : '1.0x'}
            </button>

            <div className="h-5 w-px bg-white/[0.08] hidden xl:block shrink-0" aria-hidden="true" />

            {/* Trigger, Pedal & 5-Digit Pairing */}
            <button
              type="button"
              onClick={handleToggleMic}
              aria-pressed={micTriggerEnabled}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                micTriggerEnabled
                  ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
              }`}
            >
              {micTriggerEnabled ? (
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Mikro
            </button>

            <button
              type="button"
              onClick={() => setDemoHandsActive((v) => !v)}
              aria-pressed={demoHandsActive}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                demoHandsActive
                  ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
              }`}
            >
              <Hand className="h-3.5 w-3.5" aria-hidden="true" />
              {demoHandsActive ? 'Stop' : 'Demo'}
            </button>

            <button
              type="button"
              onClick={handleToggleHudPairingCode}
              aria-pressed={hudRelayState !== 'idle' && hudRelayState !== 'error'}
              title="5-stelligen Kopplungs-Code für Partner-PC (Netlify) erzeugen"
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                hudRelayState === 'connected'
                  ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200 font-mono'
                  : hudRelayState === 'waiting_peer' || hudRelayState === 'connecting'
                  ? 'border-sky-400/50 bg-sky-400/15 text-sky-100 font-mono'
                  : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
              }`}
            >
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
              {hudRelayState === 'connected'
                ? `PC ✓ ${hudPairingCode}`
                : hudRelayState === 'waiting_peer' || hudRelayState === 'connecting'
                ? `Code ${hudPairingCode}`
                : 'PC-Code'}
            </button>

            {/* Sensitivity slider */}
            <div className="flex items-center gap-1.5 pl-1 shrink-0">
              <label
                htmlFor="sensitivity-slider"
                className="text-[11px] text-slate-400 whitespace-nowrap"
                title="Anschlag-Empfindlichkeit"
              >
                Empf.
              </label>
              <input
                id="sensitivity-slider"
                type="range"
                aria-label="Empfindlichkeit"
                min={0.1}
                max={1.0}
                step={0.05}
                value={sensitivity}
                onChange={(e) => handleSensitivityChange(parseFloat(e.target.value))}
                className="studio-slider w-16"
              />
              <span className="w-7 font-mono text-[11px] tabular-nums text-slate-300">
                {Math.round(sensitivity * 100)}%
              </span>
            </div>

            {/* Right-aligned live instrument telemetry */}
            <div className="ml-auto flex items-center gap-2 font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap shrink-0">
              <span title="Kamera-Bildrate">{fps} FPS</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span title="Audio-Latenz-Puffer">{latencyMs.toFixed(1)} ms</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span
                data-testid="active-notes-readout"
                className="min-w-[120px] text-right font-semibold text-sky-200 truncate max-w-[170px]"
              >
                {activeNotesLabel}
              </span>
            </div>
          </section>
          </details>

          {/* Optional inline status notice banner */}
          {statusNotice && (
            <div
              role="status"
              className="border-b border-sky-400/20 bg-sky-950/40 px-5 py-1.5 text-xs text-sky-200"
            >
              {statusNotice}
            </div>
          )}

          {/* Fullscreen Landscape Camera / Studio PaperPiano Canvas */}
          <LiveCameraStage
            keyboardSize={keyboardSize}
            cameraMode={cameraMode}
            ultraWideZoom={ultraWideZoom}
            focusAeLocked={focusAeLocked}
            videoRef={videoRef}
            quadCorners={quadCorners}
            isLocked={isLocked}
            activeNotes={activeNotes}
            fingertips={fingertips}
            showOverlay={true}
            onCornersChange={handleQuadCornersChange}
            onPointerNoteOn={handlePointerNoteOn}
            onPointerNoteOff={handlePointerNoteOff}
            onFpsSample={setFps}
          />

          {/* Sleek Studio Bottom Audio Bar */}
          <footer className="studio-glass flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] px-5 py-2 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-5">
              {dynamicsControl}
              <div className="flex items-center gap-2.5">
                <Volume2 className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                <label htmlFor="volume-slider" className="text-[11px] text-slate-400">
                  Master
                </label>
                <input
                  id="volume-slider"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={masterVolume}
                  onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                  className="studio-slider w-24"
                />
                <span className="w-8 font-mono text-[11px] tabular-nums text-slate-200">
                  {Math.round(masterVolume * 100)}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <label htmlFor="reverb-slider" className="text-[11px] text-slate-400">
                  Hall
                </label>
                <input
                  id="reverb-slider"
                  type="range"
                  min={0}
                  max={0.75}
                  step={0.05}
                  value={reverbMix}
                  onChange={(e) => handleReverbChange(parseFloat(e.target.value))}
                  className="studio-slider w-20"
                />
                <span className="w-8 font-mono text-[11px] tabular-nums text-slate-200">
                  {Math.round(reverbMix * 100)}%
                </span>
              </div>

              {micTriggerEnabled && (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-amber-300">Mikro-Pegel</span>
                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      className="h-full bg-amber-400 transition-transform duration-75 origin-left"
                      style={{ transform: `scaleX(${Math.max(0.04, micPeakLevel)})` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span className="text-slate-300">
                Bank: {loadedSf2Name ?? 'Integrierte GM-Engine'}
              </span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">·</span>
              <span className="hidden sm:inline">
                Tasten anklicken oder A W X E D C T G Y H U J K O L spielen · S: Sustain · F: Vollbild
              </span>
            </div>
          </footer>
        </main>
      )}

      {activeTab === 'partner' && (
        <PartnerVisualizerView
          keyboardSize={keyboardSize}
          dynamicsControl={dynamicsControl}
          midiExpression={midiExpression}
          onToggleMidiExpression={() => setMidiExpression((value) => !value)}
          presets={presets}
          selectedPresetId={selectedPresetId}
          onSelectPreset={handleSelectPreset}
          onOpenSf2Library={() => {
            setLibraryError(null);
            setLibraryOpen(true);
          }}
          loadedSf2Name={loadedSf2Name}
          storedBanksCount={storedBanks.length}
          sustainEnabled={sustainEnabled}
          onToggleSustain={handleToggleSustain}
          pcAudioEnabled={pcAudioEnabled}
          onTogglePcAudio={handleTogglePcAudio}
          masterVolume={masterVolume}
          onMasterVolumeChange={handleVolumeChange}
          reverbMix={reverbMix}
          onReverbMixChange={handleReverbChange}
          onPlayNote={handlePartnerPlayNote}
          onStopNote={handlePartnerStopNote}
          onSetRemoteSustain={handleSetRemoteSustain}
          incomingChannelRef={partnerIncomingHandlerRef}
        />
      )}

      {activeTab === 'template' && <PrintableTemplateView keyboardSize={keyboardSize} onKeyboardSizeChange={handleKeyboardSizeChange} />}

      {activeTab === 'android' && (
        <AndroidProjectExplorer onDownloadZip={handleDownloadAndroidZip} />
      )}

      <SoundFontLibraryModal
        isOpen={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        storedBanks={storedBanks}
        activeBankId={activeBankId}
        isUploading={libraryUploading}
        downloadingCatalogId={downloadingCatalogId}
        downloadProgress={downloadProgress}
        errorMessage={libraryError}
        onUploadFiles={handleStoreAndLoadSf2Files}
        onDownloadCatalogItem={handleDownloadCatalogItem}
        onSelectBank={handleSelectStoredBank}
        onDeleteBank={handleDeleteStoredBank}
      />
    </div>
  );
}
