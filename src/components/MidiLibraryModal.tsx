import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Disc,
  Download,
  ExternalLink,
  FolderOpen,
  GraduationCap,
  Music,
  Play,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatDurationMs, type StoredMidiMeta } from '../audio/midiStorage';
import { formatBytes } from '../audio/soundFontStorage';
import {
  CURATED_MIDI_PORTALS,
  MIDI_PORTAL_CATEGORIES,
  type MidiPortalCategory,
} from '../data/midiLibraryCatalog';
import { BUILTIN_MIDI_SONGS, type BuiltinSongSpec } from '../logic/midiParser';

export interface MidiLibraryModalProps {
  isOpen: boolean;
  onClose: () => void;
  storedMidis: readonly StoredMidiMeta[];
  activeSongId: string;
  errorMessage: string | null;
  onUploadMidiFiles: (files: FileList) => void;
  onSelectBuiltinSong: (spec: BuiltinSongSpec, startInLearnMode: boolean) => void;
  onSelectStoredMidi: (id: string, startInLearnMode: boolean) => void;
  onDownloadStoredMidi: (id: string) => void;
  onDeleteStoredMidi: (id: string) => void;
}

type ModalTab = 'builtin' | 'uploads' | 'recordings' | 'portals';

export const MidiLibraryModal: React.FC<MidiLibraryModalProps> = ({
  isOpen,
  onClose,
  storedMidis,
  activeSongId,
  errorMessage,
  onUploadMidiFiles,
  onSelectBuiltinSong,
  onSelectStoredMidi,
  onDownloadStoredMidi,
  onDeleteStoredMidi,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<ModalTab>('builtin');
  const [portalCategory, setPortalCategory] = useState<'all' | MidiPortalCategory>('all');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const uploadedMidis = useMemo(
    () => storedMidis.filter((m) => m.source === 'upload'),
    [storedMidis]
  );
  const recordedMidis = useMemo(
    () => storedMidis.filter((m) => m.source === 'recording'),
    [storedMidis]
  );
  const filteredPortals = useMemo(
    () =>
      portalCategory === 'all'
        ? CURATED_MIDI_PORTALS
        : CURATED_MIDI_PORTALS.filter((p) => p.category === portalCategory),
    [portalCategory]
  );

  if (!isOpen) return null;

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadMidiFiles(e.dataTransfer.files);
      setTab('uploads');
    }
  };

  return (
    <div
      className="studio-dark-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="midi-library-title"
    >
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border bg-[#0C111C] text-slate-100 shadow-2xl transition-colors ${
          isDragging ? 'border-sky-400' : 'border-white/[0.11]'
        }`}
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-4 border-b border-white/[0.08] px-5 py-3.5">
          <div>
            <h2 id="midi-library-title" className="text-sm font-semibold text-white">
              MIDI-Songs, Aufnahmen &amp; kostenlose MIDI-Bibliotheken
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Eigene .mid-Dateien per Klick oder Drag &amp; Drop laden · Dauerhaft offline gespeichert · Direkt als Leuchttasten-Lernhilfe oder Playback spielbar.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="MIDI-Bibliothek schließen"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {/* Navigation Tabs + Upload Action */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#080C14] px-5 py-2.5">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0C111C] p-0.5">
            <button
              type="button"
              onClick={() => setTab('builtin')}
              aria-pressed={tab === 'builtin'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'builtin'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Music className="h-3.5 w-3.5" aria-hidden="true" />
              Lernstücke ({BUILTIN_MIDI_SONGS.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('uploads')}
              aria-pressed={tab === 'uploads'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'uploads'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Eigene MIDIs ({uploadedMidis.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('recordings')}
              aria-pressed={tab === 'recordings'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'recordings'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Disc className="h-3.5 w-3.5" aria-hidden="true" />
              Aufnahmen ({recordedMidis.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('portals')}
              aria-pressed={tab === 'portals'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'portals'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              MIDI-Bibliotheken ({CURATED_MIDI_PORTALS.length})
            </button>
          </div>

          <div>
            <input
              ref={inputRef}
              type="file"
              accept=".mid,.midi"
              multiple
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onUploadMidiFiles(e.target.files);
                  setTab('uploads');
                }
                e.target.value = '';
              }}
              className="hidden"
              aria-label="Eigene MIDI-Dateien importieren und speichern"
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-blue-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:brightness-110 transition-all whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Eigene .mid laden
            </button>
          </div>
        </div>

        {/* Category Filter Bar for External MIDI Portals */}
        {tab === 'portals' && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/[0.06] bg-[#0A0E17] px-5 py-2">
            <button
              type="button"
              onClick={() => setPortalCategory('all')}
              aria-pressed={portalCategory === 'all'}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                portalCategory === 'all'
                  ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                  : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
              }`}
            >
              Alle Portale
            </button>
            {MIDI_PORTAL_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setPortalCategory(cat.id)}
                aria-pressed={portalCategory === cat.id}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  portalCategory === cat.id
                    ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                    : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200"
            >
              {errorMessage}
            </div>
          )}

          {isDragging && (
            <div className="rounded-xl border border-dashed border-sky-400 bg-sky-400/10 py-6 text-center text-xs font-medium text-sky-200">
              .mid- oder .midi-Datei hier loslassen, um sie dauerhaft zu speichern und zu laden
            </div>
          )}

          {/* TAB 1: Built-in Offline Learning & Concert Songs */}
          {tab === 'builtin' && (
            <div className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.08] bg-[#080C14]">
              {BUILTIN_MIDI_SONGS.map((song) => {
                const isActive = activeSongId === song.id;
                return (
                  <div
                    key={song.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-xs font-semibold text-white">
                          {song.title}
                        </span>
                        <span className="text-xs text-slate-500" aria-hidden="true">·</span>
                        <span className="text-xs text-slate-400">{song.composer}</span>
                        <span className="text-xs text-slate-500" aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] tabular-nums text-sky-300">
                          {song.difficulty} · {song.bpm} BPM
                        </span>
                        {isActive && (
                          <span className="text-[11px] font-medium text-emerald-300">
                            · Geladen
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {song.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectBuiltinSong(song, false);
                          onClose();
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.09] transition-colors whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        Playback
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectBuiltinSong(song, true);
                          onClose();
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-400/15 px-3 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/25 transition-colors whitespace-nowrap"
                      >
                        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                        Üben (Leuchttasten)
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 2 & 3: Stored Uploads & Recordings */}
          {(tab === 'uploads' || tab === 'recordings') && (
            <div className="space-y-3">
              {(() => {
                const items = tab === 'uploads' ? uploadedMidis : recordedMidis;
                if (items.length === 0) {
                  return (
                    <div className="rounded-xl border border-white/[0.08] bg-[#080C14] px-5 py-10 text-center space-y-2">
                      <p className="text-xs font-medium text-slate-200">
                        {tab === 'uploads'
                          ? 'Noch keine eigenen MIDI-Dateien gespeichert.'
                          : 'Noch keine Aufnahmen vorhanden.'}
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                        {tab === 'uploads'
                          ? 'Lade oben über „Eigene .mid laden“ eine MIDI-Datei hoch oder entdecke kostenlose Stücke im Tab „MIDI-Bibliotheken“. Alle Dateien bleiben dauerhaft lokal im Browser gespeichert.'
                          : 'Klicke im Partner-PC-Modus auf „Aufnehmen“, spiele über dein Handy-Papierklavier, Tastatur oder Maus, und beende die Aufnahme — sie erscheint sofort hier als .mid.'}
                      </p>
                    </div>
                  );
                }
                return (
                  <div className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.08] bg-[#080C14]">
                    {items.map((item) => {
                      const isActive = activeSongId === item.id;
                      const savedDate = new Date(item.savedAt).toLocaleString('de-DE', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      return (
                        <div
                          key={item.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="truncate text-xs font-semibold text-white">
                                {item.title}
                              </span>
                              {isActive && (
                                <span className="text-[11px] font-medium text-emerald-300">
                                  · Geladen
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono tabular-nums text-slate-400">
                              <span>{formatDurationMs(item.durationMs)}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.noteCount} Töne</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.bpm} BPM</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatBytes(item.sizeBytes)}</span>
                              <span aria-hidden="true">·</span>
                              <span>{savedDate}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectStoredMidi(item.id, false);
                                onClose();
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-200 hover:bg-white/[0.09] transition-colors whitespace-nowrap"
                            >
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              Playback
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onSelectStoredMidi(item.id, true);
                                onClose();
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-400/15 px-2.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/25 transition-colors whitespace-nowrap"
                            >
                              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                              Üben
                            </button>
                            <button
                              type="button"
                              onClick={() => onDownloadStoredMidi(item.id)}
                              title="Als .mid herunterladen"
                              aria-label={`${item.title} als MIDI herunterladen`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.04] text-slate-300 hover:bg-white/[0.1] hover:text-white transition-colors"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteStoredMidi(item.id)}
                              title="Aus dem lokalen Speicher löschen"
                              aria-label={`${item.title} löschen`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-slate-400 hover:border-rose-500/45 hover:text-rose-300 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}

          {/* TAB 4: Curated External MIDI Libraries */}
          {tab === 'portals' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-400 leading-relaxed">
                Lade auf diesen kostenlosen Portalen beliebige Klavier-Stücke im <span className="font-mono text-slate-200">.mid</span>-Format herunter und ziehe die Datei danach einfach hier ins Fenster — sie wird automatisch analysiert, in linke/rechte Hand aufgeteilt und offline gespeichert.
              </p>
              <div className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.08] bg-[#080C14]">
                {filteredPortals.map((portal) => (
                  <div
                    key={portal.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs font-semibold text-white">
                        {portal.name}
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {portal.description}
                      </p>
                      <div className="text-[11px] text-sky-300/90">
                        {portal.highlights}
                      </div>
                    </div>

                    <a
                      href={portal.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/12 px-3 text-xs font-medium text-sky-200 hover:bg-sky-400/22 transition-colors whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Bibliothek öffnen
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
