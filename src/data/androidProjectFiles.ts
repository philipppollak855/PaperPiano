import settingsGradle from '../../settings.gradle.kts?raw';
import rootBuildGradle from '../../build.gradle.kts?raw';
import gradleProperties from '../../gradle.properties?raw';
import wrapperProperties from '../../gradle/wrapper/gradle-wrapper.properties?raw';
import appBuildGradle from '../../app/build.gradle.kts?raw';
import proguardRules from '../../app/proguard-rules.pro?raw';
import androidManifest from '../../app/src/main/AndroidManifest.xml?raw';
import cmakeLists from '../../app/src/main/cpp/CMakeLists.txt?raw';
import tsfHeader from '../../app/src/main/cpp/tsf.h?raw';
import audioEngineCpp from '../../app/src/main/cpp/audio_engine.cpp?raw';
import mainActivityKt from '../../app/src/main/java/com/example/paperpiano/MainActivity.kt?raw';
import cameraPipelineKt from '../../app/src/main/java/com/example/paperpiano/camera/CameraPipeline.kt?raw';
import arucoHomographyKt from '../../app/src/main/java/com/example/paperpiano/vision/ArucoHomography.kt?raw';
import handTrackerKt from '../../app/src/main/java/com/example/paperpiano/vision/HandTracker.kt?raw';
import keyboardMapperKt from '../../app/src/main/java/com/example/paperpiano/logic/KeyboardMapper.kt?raw';
import nativeAudioEngineKt from '../../app/src/main/java/com/example/paperpiano/audio/NativeAudioEngine.kt?raw';
import soundFontCatalogKt from '../../app/src/main/java/com/example/paperpiano/audio/SoundFontCatalog.kt?raw';
import partnerStreamClientKt from '../../app/src/main/java/com/example/paperpiano/network/PartnerStreamClient.kt?raw';
import appUpdaterKt from '../../app/src/main/java/com/example/paperpiano/update/AppUpdater.kt?raw';
import filePathsXml from '../../app/src/main/res/xml/file_paths.xml?raw';
import paperPianoHudKt from '../../app/src/main/java/com/example/paperpiano/ui/PaperPianoHud.kt?raw';
import buildApkWorkflow from '../../.github/workflows/build-apk.yml?raw';

export interface AndroidProjectFile {
  path: string;
  module: 'Build & CI' | 'Modul A · Kamera' | 'Modul B · Kalibrierung' | 'Modul C · Hand-Tracking' | 'Modul D · Audio (C++/JNI)' | 'Modul E · Compose HUD';
  language: 'kotlin' | 'cpp' | 'cmake' | 'yaml' | 'xml' | 'properties';
  summary: string;
  content: string;
}

export const ANDROID_PROJECT_FILES: readonly AndroidProjectFile[] = [
  {
    path: '.github/workflows/build-apk.yml',
    module: 'Build & CI',
    language: 'yaml',
    summary: 'GitHub-Actions-Pipeline: Temurin 17, Gradle 9, hand_landmarker.task Download, ungezippter APK-Upload.',
    content: buildApkWorkflow,
  },
  {
    path: 'app/build.gradle.kts',
    module: 'Build & CI',
    language: 'kotlin',
    summary: 'AGP 9.0+ mit integriertem Kotlin, Prefab (Oboe 1.11.2), CameraX 1.6.2, OpenCV 4.10.0, MediaPipe 1.5.0, arm64-v8a.',
    content: appBuildGradle,
  },
  {
    path: 'build.gradle.kts',
    module: 'Build & CI',
    language: 'kotlin',
    summary: 'Root-Gradle-Konfiguration ohne org.jetbrains.kotlin.android (integrierte AGP-9-DSL).',
    content: rootBuildGradle,
  },
  {
    path: 'settings.gradle.kts',
    module: 'Build & CI',
    language: 'kotlin',
    summary: 'Repository-Setup für Google Maven & Maven Central.',
    content: settingsGradle,
  },
  {
    path: 'gradle.properties',
    module: 'Build & CI',
    language: 'properties',
    summary: 'AndroidX- & JVM-Build-Parameter.',
    content: gradleProperties,
  },
  {
    path: 'gradle/wrapper/gradle-wrapper.properties',
    module: 'Build & CI',
    language: 'properties',
    summary: 'Gradle-9.0.0-Wrapper-Konfiguration.',
    content: wrapperProperties,
  },
  {
    path: 'app/proguard-rules.pro',
    module: 'Build & CI',
    language: 'properties',
    summary: 'Keep-Regeln für JNI, OpenCV und MediaPipe.',
    content: proguardRules,
  },
  {
    path: 'app/src/main/AndroidManifest.xml',
    module: 'Modul E · Compose HUD',
    language: 'xml',
    summary: 'Querformat-Vollbild (sensorLandscape), CAMERA- & RECORD_AUDIO-Berechtigungen.',
    content: androidManifest,
  },
  {
    path: 'app/src/main/cpp/CMakeLists.txt',
    module: 'Modul D · Audio (C++/JNI)',
    language: 'cmake',
    summary: 'CMake-Prefab-Einbindung von oboe::oboe und libpaperpiano_audio.so.',
    content: cmakeLists,
  },
  {
    path: 'app/src/main/cpp/audio_engine.cpp',
    module: 'Modul D · Audio (C++/JNI)',
    language: 'cpp',
    summary: 'Oboe LowLatency/Exclusive-Callback, lock-free MIDI-Ring-Queue, TinySoundFont, Stereo-Reverb & JNI.',
    content: audioEngineCpp,
  },
  {
    path: 'app/src/main/cpp/tsf.h',
    module: 'Modul D · Audio (C++/JNI)',
    language: 'cpp',
    summary: 'Single-Header SoundFont-2-Engine (MIT, kompatible TinySoundFont-API).',
    content: tsfHeader,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/audio/NativeAudioEngine.kt',
    module: 'Modul D · Audio (C++/JNI)',
    language: 'kotlin',
    summary: 'Kotlin-JNI-Wrapper, GM-Schnellauswahl, persistenter .sf2-Import (filesDir + assets) & AudioRecord-Peak-Monitor.',
    content: nativeAudioEngineKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/audio/SoundFontCatalog.kt',
    module: 'Modul D · Audio (C++/JNI)',
    language: 'kotlin',
    summary: 'Kuratierter 7-Bank-SoundFont-Katalog (TimGM6mb, GeneralUser GS, FluidR3, MuseScore, FreePats Organ u. a.) & On-Device-Downloader.',
    content: soundFontCatalogKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/network/PartnerStreamClient.kt',
    module: 'Modul E · Compose HUD',
    language: 'kotlin',
    summary: 'Partner-PC Kopplung per 5-stelligem Code (WSS MQTT 3.1.1) inkl. allNotesOff.',
    content: partnerStreamClientKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/update/AppUpdater.kt',
    module: 'Build & CI',
    language: 'kotlin',
    summary: 'Automatischer In-App-APK-Updater über GitHub Releases mit Fortschrittsanzeige & FileProvider-Installer.',
    content: appUpdaterKt,
  },
  {
    path: 'app/src/main/res/xml/file_paths.xml',
    module: 'Build & CI',
    language: 'xml',
    summary: 'FileProvider-Pfadkonfiguration für In-App-APK-Installationen.',
    content: filePathsXml,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/camera/CameraPipeline.kt',
    module: 'Modul A · Kamera',
    language: 'kotlin',
    summary: 'CameraX 1.6.2, 60-FPS-Ziel, 0.5x-Ultraweitwinkel über kleinste Brennweite, Fokus-/AE-Lock.',
    content: cameraPipelineKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/vision/ArucoHomography.kt',
    module: 'Modul B · Kalibrierung',
    language: 'kotlin',
    summary: 'OpenCV ArUco (IDs 0–3) mit Kontrastkorrektur, Vorhersage einer verdeckten Ecke und ruhiger Klaviaturkalibrierung.',
    content: arucoHomographyKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/vision/HandTracker.kt',
    module: 'Modul C · Hand-Tracking',
    language: 'kotlin',
    summary: 'MediaPipe HandLandmarker LIVE_STREAM (2 Hände, GPU-Delegate + CPU-Fallback, Landmarks 4/8/12/16/20).',
    content: handTrackerKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/logic/KeyboardMapper.kt',
    module: 'Modul C · Hand-Tracking',
    language: 'kotlin',
    summary: 'Umschaltbares 61-/88-Tasten-Mapping (C2–C7 / A0–C8), schwarze Tasten priorisiert, hybride Tap-Erkennung.',
    content: keyboardMapperKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/ui/PaperPianoHud.kt',
    module: 'Modul E · Compose HUD',
    language: 'kotlin',
    summary: 'Jetpack Compose Material 3 Querformat-HUD, Canvas-Tasten-Overlay und 4-Ecken-Drag-Handles.',
    content: paperPianoHudKt,
  },
  {
    path: 'app/src/main/java/com/example/paperpiano/MainActivity.kt',
    module: 'Modul E · Compose HUD',
    language: 'kotlin',
    summary: 'Immersive-Mode-Activity, Berechtigungen, SAF-Dateiauswahl und Live-Pipeline-Verknüpfung.',
    content: mainActivityKt,
  },
];
