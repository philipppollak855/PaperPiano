import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderGit2 } from 'lucide-react';
import {
  ANDROID_PROJECT_FILES,
  type AndroidProjectFile,
} from '../data/androidProjectFiles';

interface AndroidProjectExplorerProps {
  onDownloadZip: () => void;
}

const MODULE_ORDER: AndroidProjectFile['module'][] = [
  'Build & CI',
  'Modul A · Kamera',
  'Modul B · Kalibrierung',
  'Modul C · Hand-Tracking',
  'Modul D · Audio (C++/JNI)',
  'Modul E · Compose HUD',
];

export const AndroidProjectExplorer: React.FC<AndroidProjectExplorerProps> = ({
  onDownloadZip,
}) => {
  const [selectedPath, setSelectedPath] = useState<string>(ANDROID_PROJECT_FILES[0].path);
  const [copied, setCopied] = useState(false);

  const selectedFile = useMemo(
    () => ANDROID_PROJECT_FILES.find((f) => f.path === selectedPath) ?? ANDROID_PROJECT_FILES[0],
    [selectedPath]
  );

  const grouped = useMemo(() => {
    const map = new Map<AndroidProjectFile['module'], AndroidProjectFile[]>();
    for (const mod of MODULE_ORDER) map.set(mod, []);
    for (const file of ANDROID_PROJECT_FILES) {
      map.get(file.module)?.push(file);
    }
    return map;
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selectedFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const lines = useMemo(() => selectedFile.content.split('\n'), [selectedFile]);

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden bg-[#090C12]">
      {/* Left file tree sidebar */}
      <aside className="w-full lg:w-80 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0D1119] overflow-y-auto">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <FolderGit2 className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
            <span className="text-xs font-semibold text-slate-100 truncate">
              PaperPianoCV (Android / AGP 9)
            </span>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
            {ANDROID_PROJECT_FILES.length} Dateien
          </span>
        </div>

        <div className="p-3 space-y-4">
          {MODULE_ORDER.map((mod) => {
            const files = grouped.get(mod) ?? [];
            if (files.length === 0) return null;
            return (
              <div key={mod}>
                <div className="px-2 pb-1.5 text-[11px] font-medium text-slate-400">
                  {mod}
                </div>
                <div className="space-y-0.5">
                  {files.map((file) => {
                    const active = file.path === selectedFile.path;
                    const displayLabel =
                      file.path === 'app/build.gradle.kts'
                        ? 'app/build.gradle.kts'
                        : file.path === 'build.gradle.kts'
                        ? 'build.gradle.kts (root)'
                        : file.path.split('/').pop() ?? file.path;
                    return (
                      <button
                        key={file.path}
                        type="button"
                        onClick={() => setSelectedPath(file.path)}
                        aria-current={active ? 'page' : undefined}
                        className={`w-full flex items-center gap-2 rounded px-2.5 py-2 text-left text-xs transition-colors ${
                          active
                            ? 'bg-cyan-500/15 text-cyan-200 font-medium'
                            : 'text-slate-300 hover:bg-slate-800/60 hover:text-slate-100'
                        }`}
                      >
                        <FileCode2
                          className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-cyan-400' : 'text-slate-500'}`}
                          aria-hidden="true"
                        />
                        <span className="truncate font-mono">{displayLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Right source viewer */}
      <section className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0D1119] px-5 py-3">
          <div className="min-w-0">
            <div className="font-mono text-xs font-medium text-slate-100 truncate">
              {selectedFile.path}
            </div>
            <p className="mt-0.5 text-xs text-slate-400 truncate">
              {selectedFile.summary}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  Kopiert
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Datei kopieren
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onDownloadZip}
              className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Android-Projekt (.zip)
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-[#090C12] p-4 font-mono text-xs leading-6">
          <table className="w-full border-collapse">
            <tbody>
              {lines.map((line, i) => (
                <tr key={i} className="hover:bg-slate-900/50">
                  <td className="w-12 select-none pr-4 text-right tabular-nums text-slate-600 align-top">
                    {i + 1}
                  </td>
                  <td className="whitespace-pre text-slate-200">{line || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#0D1119] px-5 py-2.5 text-xs text-slate-400">
          <span>
            Stack: AGP 9.0 · CameraX 1.6.2 · OpenCV 4.10.0 · MediaPipe 1.5.0 · Oboe 1.11.2 · TinySoundFont
          </span>
          <span className="font-mono tabular-nums text-slate-500">
            {lines.length} Zeilen · ABI arm64-v8a
          </span>
        </div>
      </section>
    </div>
  );
};
