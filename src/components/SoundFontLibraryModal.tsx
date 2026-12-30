import React, { useRef, useState } from 'react';
import { Check, Download, ExternalLink, FolderOpen, HardDrive, Trash2, X } from 'lucide-react';
import {
  formatBytes,
  type StoredSoundFontMeta,
} from '../audio/soundFontStorage';
import {
  CURATED_SOUNDFONTS,
  type CuratedSoundFont,
} from '../data/soundFontCatalog';

interface SoundFontLibraryModalProps {
  isOpen: boolean;
  onClose: () => void;
  storedBanks: readonly StoredSoundFontMeta[];
  activeBankId: string | null;
  isUploading: boolean;
  downloadingCatalogId: string | null;
  downloadProgress: number | null;
  errorMessage: string | null;
  onUploadFiles: (files: FileList) => void;
  onDownloadCatalogItem: (item: CuratedSoundFont) => void;
  onSelectBank: (id: string | null) => void;
  onDeleteBank: (id: string) => void;
}

type ModalTab = 'catalog' | 'library';

export const SoundFontLibraryModal: React.FC<SoundFontLibraryModalProps> = ({
  isOpen,
  onClose,
  storedBanks,
  activeBankId,
  isUploading,
  downloadingCatalogId,
  downloadProgress,
  errorMessage,
  onUploadFiles,
  onDownloadCatalogItem,
  onSelectBank,
  onDeleteBank,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<ModalTab>('catalog');

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sf2-library-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-slate-700 bg-[#0D1119] text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-5 py-3.5">
          <div>
            <h2 id="sf2-library-title" className="text-sm font-semibold text-slate-100">
              SoundFont-Bibliothek &amp; Katalog (.sf2)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Offline-Speicherung im Browser (IndexedDB) · TimGM6mb &amp; GeneralUser GS v1.44 werden im Android-APK-Build automatisch eingebettet.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Bibliothek schließen"
            className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Clean segmented tabs + quick upload trigger */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#090C12] px-5 py-2.5">
          <div className="inline-flex rounded border border-slate-800 bg-[#0D1119] p-0.5">
            <button
              type="button"
              onClick={() => setTab('catalog')}
              aria-pressed={tab === 'catalog'}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'catalog'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              SoundFont-Katalog ({CURATED_SOUNDFONTS.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('library')}
              aria-pressed={tab === 'library'}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'library'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Gespeichert ({storedBanks.length})
            </button>
          </div>

          <div>
            <input
              ref={inputRef}
              type="file"
              accept=".sf2"
              multiple
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onUploadFiles(e.target.files);
                  setTab('library');
                }
                e.target.value = '';
              }}
              className="hidden"
              aria-label="Lokale .sf2-Datei(en) dauerhaft speichern"
            />
            <button
              type="button"
              disabled={isUploading || downloadingCatalogId !== null}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              {isUploading ? 'Speichere …' : 'Eigene .sf2 hochladen'}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMessage && (
            <div role="alert" className="rounded border border-rose-500/40 bg-rose-950/40 px-3.5 py-2 text-xs text-rose-200">
              {errorMessage}
            </div>
          )}

          {tab === 'catalog' && (
            <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-[#090C12]">
              {CURATED_SOUNDFONTS.map((item) => {
                const storedMatch = storedBanks.find(
                  (b) => b.fileName.toLowerCase() === item.fileName.toLowerCase() || b.id === `catalog-${item.id}`
                );
                const isActive = storedMatch !== undefined && activeBankId === storedMatch.id;
                const isDownloading = downloadingCatalogId === item.id;

                const statusTone =
                  item.mobileReady === 'apk-default'
                    ? 'text-emerald-400'
                    : item.mobileReady === 'recommended'
                    ? 'text-cyan-400'
                    : item.mobileReady === 'large'
                    ? 'text-amber-400'
                    : 'text-rose-400';

                return (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-xs font-semibold text-slate-100">
                          {item.name}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-slate-400">
                          {item.sizeLabel} · {item.license}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {item.description}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className={`font-medium ${statusTone}`}>
                          {item.recommendation}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300 underline decoration-slate-700 underline-offset-2"
                        >
                          {item.sourceLabel}
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </div>

                      {isDownloading && (
                        <div className="pt-1.5 flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-slate-800">
                            <div
                              className="h-full bg-cyan-400 transition-transform duration-150 origin-left"
                              style={{ transform: `scaleX(${Math.max(0.06, downloadProgress ?? 0.15)})` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-cyan-300">
                            {downloadProgress !== null ? `${Math.round(downloadProgress * 100)}%` : 'Lädt …'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {storedMatch ? (
                        <button
                          type="button"
                          onClick={() => onSelectBank(storedMatch.id)}
                          className={`inline-flex items-center gap-1 rounded border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            isActive
                              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60'
                          }`}
                        >
                          {isActive && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                          {isActive ? 'Aktiv' : 'Aktivieren'}
                        </button>
                      ) : item.directSf2Url ? (
                        <button
                          type="button"
                          disabled={downloadingCatalogId !== null || isUploading}
                          onClick={() => onDownloadCatalogItem(item)}
                          className="inline-flex items-center gap-1.5 rounded border border-cyan-500/60 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          {isDownloading ? 'Lädt …' : 'Direkt laden'}
                        </button>
                      ) : (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          Quelle öffnen
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'library' && (
            <div className="space-y-4">
              <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-[#090C12]">
                {/* Built-in fallback engine row */}
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100">
                      Integrierte GM-Engine (Offline-Synthesizer)
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Konzertflügel · E-Piano · Cembalo · Kirchenorgel · Streicher-Ensemble
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectBank(null)}
                    className={`inline-flex items-center gap-1 rounded border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeBankId === null
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                        : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    {activeBankId === null && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    {activeBankId === null ? 'Aktiv' : 'Aktivieren'}
                  </button>
                </div>

                {storedBanks.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-slate-500">
                    Noch keine .sf2-Dateien offline gespeichert. Lade im Tab „SoundFont-Katalog“ z. B. TimGM6mb oder GeneralUser GS direkt herunter oder wähle oben „Eigene .sf2 hochladen“.
                  </div>
                ) : (
                  storedBanks.map((bank) => {
                    const isActive = activeBankId === bank.id;
                    return (
                      <div
                        key={bank.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <HardDrive className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-slate-100">
                              {bank.name}
                            </div>
                            <div className="truncate font-mono text-[11px] tabular-nums text-slate-400">
                              {bank.fileName} · {formatBytes(bank.sizeBytes)} · {bank.presetCount} Presets
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onSelectBank(bank.id)}
                            className={`inline-flex items-center gap-1 rounded border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              isActive
                                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                                : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60'
                            }`}
                          >
                            {isActive && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                            {isActive ? 'Aktiv' : 'Aktivieren'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteBank(bank.id)}
                            aria-label={`SoundFont ${bank.name} löschen`}
                            className="rounded border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-300 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="border-t border-slate-800 pt-3 text-xs text-slate-400 leading-relaxed">
                <strong className="text-slate-200">Android-APK &amp; CI-Automatik:</strong>{' '}
                Im enthaltenen GitHub-Actions-Workflow werden TimGM6mb.sf2 (6 MB) und GeneralUser GS SoftSynth v1.44 (31 MB) beim Bauen automatisch in{' '}
                <span className="font-mono text-slate-300">app/src/main/assets/soundfonts/</span> eingebettet. Große Profi-Bänke wie FluidR3_GM.sf2 (142 MB) oder MuseScore_General.sf2 (206 MB) bleiben außerhalb von Git und werden einmalig direkt auf dem Smartphone dauerhaft gespeichert.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
