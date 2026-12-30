package com.example.paperpiano

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Matrix
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.example.paperpiano.audio.AcousticTapMonitor
import com.example.paperpiano.audio.InstalledSoundFont
import com.example.paperpiano.audio.NativeAudioEngine
import com.example.paperpiano.audio.Sf2CatalogItem
import com.example.paperpiano.camera.CameraLensOption
import com.example.paperpiano.camera.CameraPipeline
import com.example.paperpiano.logic.FingerKeyboardSample
import com.example.paperpiano.logic.KeyboardMapper
import com.example.paperpiano.logic.NoteEvent
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.network.PartnerStreamClient
import com.example.paperpiano.ui.PaperPianoHud
import com.example.paperpiano.update.AppUpdater
import com.example.paperpiano.update.AvailableUpdate
import com.example.paperpiano.update.UpdateUiState
import com.example.paperpiano.vision.ArucoHomography
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.HandTracker
import com.example.paperpiano.vision.Point2f
import kotlinx.coroutines.launch
import org.opencv.android.OpenCVLoader
import org.opencv.android.Utils
import org.opencv.core.Mat
import org.opencv.imgproc.Imgproc
import java.io.File

class MainActivity : ComponentActivity() {
    private val audioEngine = NativeAudioEngine()
    private val acousticMonitor = AcousticTapMonitor()
    private val keyboardMapper = KeyboardMapper()
    private val partnerStream = PartnerStreamClient()
    private lateinit var arucoHomography: ArucoHomography
    private lateinit var handTracker: HandTracker
    private lateinit var cameraPipeline: CameraPipeline
    private lateinit var appUpdater: AppUpdater
    private var displayManager: DisplayManager? = null

    private var presetsState by mutableStateOf(NativeAudioEngine.GM_QUICK_PRESETS)
    private var selectedPresetIdx by mutableIntStateOf(0)
    private var installedSoundFonts by mutableStateOf<List<InstalledSoundFont>>(emptyList())
    private var activeSoundFontName by mutableStateOf("Standard-Synth")
    private var downloadingSf2Id by mutableStateOf<String?>(null)
    private var downloadingSf2Progress by mutableIntStateOf(0)
    private var isLocked by mutableStateOf(false)
    private var availableLenses by mutableStateOf(listOf(CameraPipeline.DEFAULT_MAIN_LENS))
    private var selectedLensId by mutableStateOf<String?>(null)
    private var micTriggerEnabled by mutableStateOf(true)
    private var sustainEnabled by mutableStateOf(false)
    private var sensitivity by mutableFloatStateOf(0.55f)
    private var fps by mutableIntStateOf(60)
    private var activeMidiNotes by mutableStateOf<Set<Int>>(emptySet())
    private var latestFingertips by mutableStateOf<List<FingertipPoint>>(emptyList())
    private var quadCorners by mutableStateOf<List<Point2f>>(emptyList())
    private var autoArucoEnabled by mutableStateOf(true)
    private var visibleMarkerIds by mutableStateOf<Set<Int>>(emptySet())
    private var linesLocked by mutableStateOf(false)
    private var cameraAspectRatio by mutableFloatStateOf(16f / 9f)
    private var autoMirrorEnabled by mutableStateOf(true)
    private var mirrorX by mutableStateOf(false)
    private var mirrorY by mutableStateOf(false)
    private var updateState by mutableStateOf<UpdateUiState>(UpdateUiState.Idle)
    private var pendingInstallApk: File? = null
    private var pendingInstallUpdate: AvailableUpdate? = null
    private var partnerLinkState by mutableStateOf(PartnerLinkState.IDLE)
    private var partnerCode by mutableStateOf("")

    @Volatile
    private var activeMirrorX: Boolean = false

    @Volatile
    private var activeMirrorY: Boolean = false

    @Volatile
    private var lastDisplayRotation: Int = Surface.ROTATION_90

    @Volatile
    private var isDownloadingUpdate: Boolean = false

    private class LumaSnapshot(val width: Int, val height: Int, val luma: FloatArray)

    @Volatile
    private var latestLumaSnapshot: LumaSnapshot? = null

    private val mapperLock = Any()
    private val activeMidiMirror = HashSet<Int>()

    private var arucoFrameSkip = 0
    private var frameCounter = 0
    private var lastFpsWindowMs = System.currentTimeMillis()
    private var previewView: PreviewView? = null

    private val defaultQuadCorners = listOf(
        Point2f(0.085f, 0.25f), // Top-Left
        Point2f(0.915f, 0.25f), // Top-Right
        Point2f(0.955f, 0.78f), // Bottom-Right
        Point2f(0.045f, 0.78f), // Bottom-Left
    )

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            syncDisplayRotationWithCamera()
        }
    }

    private val sf2PickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            val loaded = audioEngine.loadSoundFontFromUri(this, uri)
            if (!loaded.isNullOrEmpty()) {
                presetsState = loaded
                selectedPresetIdx = 0
                audioEngine.setPreset(0)
                refreshInstalledSoundFonts()
            }
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { granted ->
        if (granted[Manifest.permission.CAMERA] == true) {
            bindCamera()
        }
        if (granted[Manifest.permission.RECORD_AUDIO] == true && micTriggerEnabled) {
            acousticMonitor.start(lifecycleScope)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        keepScreenAwake()
        enterImmersiveMode()
        OpenCVLoader.initLocal()

        arucoHomography = ArucoHomography()
        appUpdater = AppUpdater(this)
        val restoredCorners = loadSavedCorners()
        if (restoredCorners != null) {
            arucoHomography.updateManualCorners(restoredCorners)
        }
        autoArucoEnabled = true
        quadCorners = arucoHomography.corners

        displayManager = getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
        lastDisplayRotation = currentDisplayRotation()
        displayManager?.registerDisplayListener(displayListener, Handler(Looper.getMainLooper()))

        // Check silently for a newer GitHub Release APK on launch
        checkForAppUpdate(showChecking = false)

        audioEngine.start()
        audioEngine.loadPersistedOrBundledSoundFont(this)?.let { restoredPresets ->
            if (restoredPresets.isNotEmpty()) {
                presetsState = restoredPresets
                selectedPresetIdx = 0
                audioEngine.setPreset(0)
            }
        }
        refreshInstalledSoundFonts()

        handTracker = HandTracker(this) { tips ->
            try {
                val lumaFrame = latestLumaSnapshot
                val nowMs = System.currentTimeMillis()
                val enrichedTips = tips.map { tip ->
                    val shadow = if (lumaFrame != null) {
                        measureFingertipShadowGap(
                            frame = lumaFrame,
                            xNorm = tip.xNorm,
                            yNorm = tip.yNorm,
                            dipXNorm = tip.dipXNorm,
                            dipYNorm = tip.dipYNorm,
                        )
                    } else {
                        0.30f
                    }
                    tip.copy(shadowContact = shadow)
                }

                val mappedSamples = enrichedTips.mapNotNull { tip ->
                    val kbPt = arucoHomography.screenToKeyboard(tip.xNorm, tip.yNorm) ?: return@mapNotNull null
                    FingerKeyboardSample(
                        fingerId = tip.fingerId,
                        u = kbPt.x,
                        v = kbPt.y,
                        z = -tip.zDepth,
                        knuckleDip = tip.knuckleDip,
                        isolatedDip = tip.isolatedDip,
                        shadowContact = tip.shadowContact,
                        timestampMs = tip.timestampMs,
                    )
                }

                val snapshotActiveNotes: Set<Int>
                synchronized(mapperLock) {
                    val tapEv = if (micTriggerEnabled) acousticMonitor.recentTapEvent(nowMs) else null
                    val (events, consumedMicTap) = keyboardMapper.processFrame(
                        samples = mappedSamples,
                        acousticTapStrength = tapEv?.strength ?: 0f,
                        acousticTapTimestampMs = tapEv?.timestampMs ?: 0L,
                    )
                    if (consumedMicTap) {
                        acousticMonitor.consumeTap()
                    }
                    val hadActive = activeMidiMirror.isNotEmpty()
                    for (ev in events) {
                        when (ev) {
                            is NoteEvent.NoteOn -> {
                                audioEngine.noteOn(ev.midi, ev.velocity)
                                partnerStream.sendNoteOn(ev.midi, ev.velocity)
                                activeMidiMirror.add(ev.midi)
                            }
                            is NoteEvent.NoteOff -> {
                                audioEngine.noteOff(ev.midi)
                                partnerStream.sendNoteOff(ev.midi)
                                activeMidiMirror.remove(ev.midi)
                            }
                        }
                    }
                    if (hadActive && activeMidiMirror.isEmpty()) {
                        partnerStream.sendAllNotesOff()
                    }
                    snapshotActiveNotes = activeMidiMirror.toSet()
                }

                // Always update Jetpack Compose mutableState on the Main/UI thread!
                runOnUiThread {
                    latestFingertips = enrichedTips
                    activeMidiNotes = snapshotActiveNotes
                }
            } catch (_: Throwable) {
                // Keep hand-tracking callback resilient against transient errors
            }
        }

        cameraPipeline = CameraPipeline(
            context = this,
            onFrame = { imageProxy ->
                try {
                    if (!isDownloadingUpdate) {
                        val rawBitmap = imageProxy.toBitmap()
                        val rotation = imageProxy.imageInfo.rotationDegrees
                        val mx = activeMirrorX
                        val my = activeMirrorY

                        // Transform source bitmap identically to PreviewView BEFORE ArUco, MediaPipe & Shadow analysis
                        val bitmap = transformCameraBitmap(rawBitmap, rotation, mx, my)
                        if (bitmap !== rawBitmap && !rawBitmap.isRecycled) {
                            rawBitmap.recycle()
                        }
                        val ts = System.currentTimeMillis()

                        if (bitmap.height > 0) {
                            val ratio = bitmap.width.toFloat() / bitmap.height.toFloat()
                            if (kotlin.math.abs(ratio - cameraAspectRatio) > 0.01f) {
                                runOnUiThread { cameraAspectRatio = ratio }
                            }
                        }

                        latestLumaSnapshot = captureLumaSnapshot(bitmap)

                        if (autoArucoEnabled && !arucoHomography.isLocked) {
                            arucoFrameSkip = (arucoFrameSkip + 1) % 2
                            if (arucoFrameSkip == 0) {
                                val rgba = Mat()
                                val gray = Mat()
                                Utils.bitmapToMat(bitmap, rgba)
                                Imgproc.cvtColor(rgba, gray, Imgproc.COLOR_RGBA2GRAY)
                                val res = arucoHomography.detectAndUpdate(gray, bitmap.width, bitmap.height)
                                rgba.release()
                                gray.release()
                                val updatedCorners = if (res.updated) arucoHomography.corners else null
                                runOnUiThread {
                                    visibleMarkerIds = res.visibleMarkerIds
                                    linesLocked = res.linesLocked
                                    if (autoMirrorEnabled && (res.requestFlipX || res.requestFlipY)) {
                                        setMirrorState(
                                            newX = activeMirrorX xor res.requestFlipX,
                                            newY = activeMirrorY xor res.requestFlipY,
                                        )
                                        arucoHomography.resetMemory()
                                    } else if (updatedCorners != null) {
                                        quadCorners = updatedCorners
                                    }
                                }
                            }
                        }
                        handTracker.detectAsync(bitmap, ts)

                        frameCounter++
                        if (ts - lastFpsWindowMs >= 1000L) {
                            fps = frameCounter
                            frameCounter = 0
                            lastFpsWindowMs = ts
                        }
                    }
                } catch (_: Throwable) {
                    // Never crash the app on transient camera/CV memory spikes
                } finally {
                    imageProxy.close()
                }
            },
            onLensesDiscovered = { lenses, activeId ->
                runOnUiThread {
                    availableLenses = lenses
                    selectedLensId = activeId
                }
            },
        )

        setContent {
            val activeLabel = remember(activeMidiNotes) {
                if (activeMidiNotes.isEmpty()) "—"
                else activeMidiNotes.sorted().joinToString(" + ") { keyboardMapper.midiToName(it) }
            }
            PaperPianoHud(
                presets = presetsState,
                selectedPresetIndex = selectedPresetIdx,
                onSelectPreset = { idx ->
                    selectedPresetIdx = idx
                    val program = presetsState.getOrNull(idx)?.gmProgram ?: idx
                    audioEngine.setPreset(program)
                },
                installedSoundFonts = installedSoundFonts,
                activeSoundFontName = activeSoundFontName,
                onSelectInstalledSf2 = { bank ->
                    val loaded = audioEngine.loadInstalledSoundFont(this, bank)
                    if (!loaded.isNullOrEmpty()) {
                        presetsState = loaded
                        selectedPresetIdx = 0
                        audioEngine.setPreset(0)
                        refreshInstalledSoundFonts()
                    }
                },
                onImportSf2 = { sf2PickerLauncher.launch(arrayOf("*/*")) },
                downloadingSf2Id = downloadingSf2Id,
                downloadingSf2Progress = downloadingSf2Progress,
                onDownloadSf2Item = { item -> downloadCatalogSoundFont(item) },
                onOpenUrl = { url -> openExternalUrl(url) },
                isLocked = isLocked,
                onToggleLock = {
                    isLocked = !isLocked
                    arucoHomography.isLocked = isLocked
                    cameraPipeline.setFocusAndExposureLock(isLocked)
                    if (isLocked) saveCorners(quadCorners)
                },
                autoArucoEnabled = autoArucoEnabled,
                visibleMarkerIds = visibleMarkerIds,
                linesLocked = linesLocked,
                onToggleAutoAruco = {
                    val next = !autoArucoEnabled
                    autoArucoEnabled = next
                    if (next) {
                        isLocked = false
                        arucoHomography.isLocked = false
                        arucoHomography.resetMemory()
                        linesLocked = false
                        cameraPipeline.setFocusAndExposureLock(false)
                    } else {
                        visibleMarkerIds = emptySet()
                        linesLocked = false
                    }
                },
                onResetCalibration = {
                    isLocked = false
                    arucoHomography.isLocked = false
                    arucoHomography.resetMemory()
                    autoArucoEnabled = true
                    visibleMarkerIds = emptySet()
                    linesLocked = false
                    arucoHomography.updateManualCorners(defaultQuadCorners)
                    quadCorners = arucoHomography.corners
                    cameraPipeline.setFocusAndExposureLock(false)
                    clearSavedCorners()
                },
                availableLenses = availableLenses,
                selectedLensId = selectedLensId,
                onSelectLens = { lensId ->
                    selectedLensId = lensId
                    arucoHomography.resetMemory()
                    bindCamera()
                },
                micTriggerEnabled = micTriggerEnabled,
                onToggleMicTrigger = {
                    micTriggerEnabled = !micTriggerEnabled
                    keyboardMapper.micTriggerEnabled = micTriggerEnabled
                    if (micTriggerEnabled) acousticMonitor.start(lifecycleScope) else acousticMonitor.stop()
                },
                sustainEnabled = sustainEnabled,
                onToggleSustain = {
                    sustainEnabled = !sustainEnabled
                    audioEngine.setSustain(sustainEnabled)
                    partnerStream.sendSustain(sustainEnabled)
                },
                sensitivity = sensitivity,
                onSensitivityChange = {
                    sensitivity = it
                    keyboardMapper.sensitivity = it
                },
                fps = fps,
                latencyMs = audioEngine.getLatencyMs(),
                activeNotesLabel = activeLabel,
                keys = keyboardMapper.keys,
                activeMidiNotes = activeMidiNotes,
                quadCorners = quadCorners,
                cameraAspectRatio = cameraAspectRatio,
                mirrorX = mirrorX,
                mirrorY = mirrorY,
                autoMirrorEnabled = autoMirrorEnabled,
                onSelectMirrorMode = { auto, flipX, flipY ->
                    autoMirrorEnabled = auto
                    setMirrorState(newX = flipX, newY = flipY)
                    arucoHomography.resetMemory()
                },
                currentVersionName = appUpdater.currentVersionName(),
                currentVersionCode = appUpdater.currentVersionCode(),
                updateState = updateState,
                onCheckForUpdate = { checkForAppUpdate(showChecking = true) },
                onStartUpdateDownload = { startApkDownload(it) },
                onOpenInstallPermission = { appUpdater.openInstallPermissionSettings() },
                onInstallDownloadedApk = { triggerPendingApkInstall() },
                onUpdateCorners = { newCorners ->
                    autoArucoEnabled = false
                    visibleMarkerIds = emptySet()
                    arucoHomography.updateManualCorners(newCorners)
                    quadCorners = arucoHomography.corners
                },
                onFinishCornerDrag = {
                    saveCorners(quadCorners)
                },
                fingertips = latestFingertips,
                partnerLinkState = partnerLinkState,
                partnerCode = partnerCode,
                onTogglePartnerLink = {
                    if (partnerLinkState == PartnerLinkState.IDLE || partnerLinkState == PartnerLinkState.ERROR) {
                        partnerStream.startPairing(lifecycleScope) { state, code ->
                            runOnUiThread {
                                partnerLinkState = state
                                partnerCode = code
                            }
                        }
                    } else {
                        partnerStream.disconnect()
                        partnerLinkState = PartnerLinkState.IDLE
                        partnerCode = ""
                    }
                },
            ) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        PreviewView(ctx).also { view ->
                            view.implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                            view.scaleType = PreviewView.ScaleType.FILL_CENTER
                            view.keepScreenOn = true
                            previewView = view
                            requestPermissionsAndBind()
                        }
                    },
                    update = { view ->
                        view.scaleX = if (mirrorX) -1f else 1f
                        view.scaleY = if (mirrorY) -1f else 1f
                    },
                )
            }
        }
    }

    private fun refreshInstalledSoundFonts() {
        installedSoundFonts = audioEngine.listAvailableSoundFonts(this)
        activeSoundFontName = audioEngine.activeSoundFontName
    }

    private fun setMirrorState(newX: Boolean, newY: Boolean) {
        activeMirrorX = newX
        activeMirrorY = newY
        mirrorX = newX
        mirrorY = newY
    }

    private fun currentDisplayRotation(): Int {
        return previewView?.display?.rotation
            ?: if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
                display?.rotation ?: Surface.ROTATION_90
            } else {
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay?.rotation ?: Surface.ROTATION_90
            }
    }

    private fun syncDisplayRotationWithCamera() {
        val rot = currentDisplayRotation()
        if (rot != lastDisplayRotation) {
            lastDisplayRotation = rot
            if (::cameraPipeline.isInitialized) {
                cameraPipeline.updateTargetRotation(rot)
            }
            if (::arucoHomography.isInitialized) {
                arucoHomography.resetMemory()
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        syncDisplayRotationWithCamera()
    }

    private fun downloadCatalogSoundFont(item: Sf2CatalogItem) {
        val directUrl = item.directSf2Url ?: return
        if (downloadingSf2Id != null) return
        downloadingSf2Id = item.id
        downloadingSf2Progress = 0
        lifecycleScope.launch {
            val loaded = audioEngine.downloadAndLoadSoundFont(
                context = this@MainActivity,
                url = directUrl,
                fileName = item.fileName,
            ) { pct ->
                runOnUiThread { downloadingSf2Progress = pct }
            }
            if (!loaded.isNullOrEmpty()) {
                presetsState = loaded
                selectedPresetIdx = 0
                audioEngine.setPreset(0)
                refreshInstalledSoundFonts()
            }
            downloadingSf2Id = null
            downloadingSf2Progress = 0
        }
    }

    private fun openExternalUrl(url: String) {
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }
    }

    private fun checkForAppUpdate(showChecking: Boolean) {
        if (showChecking) updateState = UpdateUiState.Checking
        lifecycleScope.launch {
            val result = appUpdater.checkForUpdate()
            result.onSuccess { found ->
                if (found != null) {
                    val completed = appUpdater.findCompletedApk(found.versionCode)
                    if (completed != null) {
                        // Already downloaded earlier (e.g. before OS permission restart) -> never lose progress!
                        pendingInstallApk = completed
                        pendingInstallUpdate = found
                        updateState = if (appUpdater.canInstallApks()) {
                            UpdateUiState.ReadyToInstall(found, completed)
                        } else {
                            UpdateUiState.NeedsInstallPermission(found, completed)
                        }
                    } else {
                        val partialMb = appUpdater.partialDownloadMb(found.versionCode)
                        updateState = UpdateUiState.Available(found, partialDownloadedMb = partialMb)
                    }
                } else if (showChecking) {
                    updateState = UpdateUiState.UpToDate(appUpdater.currentVersionName(), appUpdater.currentVersionCode())
                } else {
                    updateState = UpdateUiState.Idle
                }
            }.onFailure { err ->
                if (showChecking) {
                    updateState = UpdateUiState.Error(err.message ?: "Update-Prüfung fehlgeschlagen.")
                }
            }
        }
    }

    private fun startApkDownload(update: AvailableUpdate) {
        if (isDownloadingUpdate) return
        val existingCompleted = appUpdater.findCompletedApk(update.versionCode)
        if (existingCompleted != null) {
            pendingInstallApk = existingCompleted
            pendingInstallUpdate = update
            if (appUpdater.canInstallApks()) {
                updateState = UpdateUiState.ReadyToInstall(update, existingCompleted)
                launchInstallerSafely(update, existingCompleted)
            } else {
                updateState = UpdateUiState.NeedsInstallPermission(update, existingCompleted)
            }
            return
        }

        val partialMb = appUpdater.partialDownloadMb(update.versionCode)
        val totalMbInit = update.apkSizeBytes / (1024f * 1024f)
        val initPct = if (totalMbInit > 0f) ((partialMb / totalMbInit) * 100f).toInt().coerceIn(0, 99) else 0
        isDownloadingUpdate = true
        updateState = UpdateUiState.Downloading(update, initPct, partialMb, totalMbInit)
        lifecycleScope.launch {
            try {
                val result = appUpdater.downloadApk(update) { pct, dlMb, totalMb ->
                    runOnUiThread {
                        updateState = UpdateUiState.Downloading(update, pct, dlMb, totalMb)
                    }
                }
                result.onSuccess { apkFile ->
                    pendingInstallApk = apkFile
                    pendingInstallUpdate = update
                    if (appUpdater.canInstallApks()) {
                        updateState = UpdateUiState.ReadyToInstall(update, apkFile)
                        launchInstallerSafely(update, apkFile)
                    } else {
                        updateState = UpdateUiState.NeedsInstallPermission(update, apkFile)
                    }
                }.onFailure { err ->
                    updateState = UpdateUiState.Error(
                        message = err.message ?: "APK-Download fehlgeschlagen.",
                        fallbackUrl = update.apkUrl,
                    )
                }
            } finally {
                isDownloadingUpdate = false
            }
        }
    }

    private fun launchInstallerSafely(update: AvailableUpdate, apkFile: File) {
        val res = appUpdater.launchApkInstaller(apkFile)
        res.onFailure { err ->
            updateState = UpdateUiState.Error(
                message = err.message ?: "Paketinstaller konnte nicht gestartet werden.",
                fallbackUrl = update.apkUrl,
            )
        }
    }

    private fun triggerPendingApkInstall() {
        val file = pendingInstallApk ?: return
        val upd = pendingInstallUpdate ?: return
        if (!appUpdater.canInstallApks()) {
            updateState = UpdateUiState.NeedsInstallPermission(upd, file)
            appUpdater.openInstallPermissionSettings()
            return
        }
        updateState = UpdateUiState.ReadyToInstall(upd, file)
        launchInstallerSafely(upd, file)
    }

    override fun onPause() {
        super.onPause()
        synchronized(mapperLock) {
            val stopEvents = keyboardMapper.resetAllActive()
            for (ev in stopEvents) {
                if (ev is NoteEvent.NoteOff) {
                    audioEngine.noteOff(ev.midi)
                }
            }
            if (activeMidiMirror.isNotEmpty()) {
                activeMidiMirror.clear()
                partnerStream.sendAllNotesOff()
            }
        }
        activeMidiNotes = emptySet()
    }

    override fun onResume() {
        super.onResume()
        keepScreenAwake()
        enterImmersiveMode()
        syncDisplayRotationWithCamera()
        // Auto-resume APK installation the instant user returns from "Allow from this source"!
        val st = updateState
        if (st is UpdateUiState.NeedsInstallPermission && appUpdater.canInstallApks()) {
            updateState = UpdateUiState.ReadyToInstall(st.update, st.apkFile)
            launchInstallerSafely(st.update, st.apkFile)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            keepScreenAwake()
            enterImmersiveMode()
        }
    }

    private fun keepScreenAwake() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun transformCameraBitmap(source: Bitmap, rotation: Int, flipX: Boolean, flipY: Boolean): Bitmap {
        if (rotation == 0 && !flipX && !flipY) return source
        val matrix = Matrix().apply {
            if (rotation != 0) postRotate(rotation.toFloat())
            if (flipX || flipY) postScale(if (flipX) -1f else 1f, if (flipY) -1f else 1f)
        }
        return Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
    }

    private fun saveCorners(corners: List<Point2f>) {
        if (corners.size != 4) return
        val prefs = getSharedPreferences("paperpiano_prefs", Context.MODE_PRIVATE)
        val encoded = corners.joinToString(",") { "${it.x}:${it.y}" }
        prefs.edit().putString("quad_corners", encoded).apply()
    }

    private fun clearSavedCorners() {
        getSharedPreferences("paperpiano_prefs", Context.MODE_PRIVATE)
            .edit()
            .remove("quad_corners")
            .apply()
    }

    private fun loadSavedCorners(): List<Point2f>? {
        val encoded = getSharedPreferences("paperpiano_prefs", Context.MODE_PRIVATE)
            .getString("quad_corners", null) ?: return null
        val parts = encoded.split(",")
        if (parts.size != 4) return null
        return try {
            parts.map { pair ->
                val xy = pair.split(":")
                Point2f(xy[0].toFloat().coerceIn(0.01f, 0.99f), xy[1].toFloat().coerceIn(0.05f, 0.98f))
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun captureLumaSnapshot(bitmap: Bitmap): LumaSnapshot {
        // Fast direct stride sampling without allocating a scaled Bitmap per frame (keeps 50-60 FPS!)
        val bw = bitmap.width
        val bh = bitmap.height
        val stride = (bw / 320).coerceAtLeast(1)
        val sw = (bw / stride).coerceAtLeast(1)
        val sh = (bh / stride).coerceAtLeast(1)
        val rowBuf = IntArray(bw)
        val luma = FloatArray(sw * sh)
        for (sy in 0 until sh) {
            bitmap.getPixels(rowBuf, 0, bw, 0, sy * stride, bw, 1)
            val rowOff = sy * sw
            for (sx in 0 until sw) {
                val c = rowBuf[sx * stride]
                val r = (c shr 16) and 0xFF
                val g = (c shr 8) and 0xFF
                val b = c and 0xFF
                luma[rowOff + sx] = (0.299f * r + 0.587f * g + 0.114f * b) / 255f
            }
        }
        return LumaSnapshot(sw, sh, luma)
    }

    /**
     * Directional Shadow-Gap Detector ahead of the fingertip pad:
     * - Hovering finger: a bright paper strip sits directly ahead of the tip (2..4 px) before the cast shadow (5..10 px).
     * - Touching finger: the bright paper gap vanishes completely as the fingertip merges with its contact shadow!
     */
    private fun measureFingertipShadowGap(
        frame: LumaSnapshot,
        xNorm: Float,
        yNorm: Float,
        dipXNorm: Float,
        dipYNorm: Float,
    ): Float {
        val cx = (xNorm * frame.width).toInt().coerceIn(6, frame.width - 7)
        val cy = (yNorm * frame.height).toInt().coerceIn(6, frame.height - 7)

        // Finger forward unit vector (DIP -> Tip)
        var fx = (xNorm - dipXNorm) * frame.width
        var fy = (yNorm - dipYNorm) * frame.height
        val fLen = kotlin.math.hypot(fx, fy)
        if (fLen > 0.5f) {
            fx /= fLen
            fy /= fLen
        } else {
            fx = 0f
            fy = -1f
        }
        val pxPerp = -fy
        val pyPerp = fx

        // 1. Sample immediate rim right in front of fingertip pad (dist 2..4 px along forward & +-45 deg)
        var nearMin = 1f
        var nearMax = 0f
        var nearSum = 0f
        var nearCount = 0
        val latOffsets = floatArrayOf(-1.2f, 0f, 1.2f)
        for (dist in 2..4) {
            for (lat in latOffsets) {
                val sx = (cx + fx * dist + pxPerp * lat).toInt().coerceIn(0, frame.width - 1)
                val sy = (cy + fy * dist + pyPerp * lat).toInt().coerceIn(0, frame.height - 1)
                val v = frame.luma[sy * frame.width + sx]
                if (v < nearMin) nearMin = v
                if (v > nearMax) nearMax = v
                nearSum += v
                nearCount++
            }
        }
        val nearMean = if (nearCount > 0) nearSum / nearCount else 0.5f

        // 2. Sample displaced shadow zone slightly further out (dist 5..9 px)
        var farMin = 1f
        for (dist in 5..9) {
            for (lat in latOffsets) {
                val sx = (cx + fx * dist + pxPerp * lat).toInt().coerceIn(0, frame.width - 1)
                val sy = (cy + fy * dist + pyPerp * lat).toInt().coerceIn(0, frame.height - 1)
                val v = frame.luma[sy * frame.width + sx]
                if (v < farMin) farMin = v
            }
        }

        // 3. Local white-paper reference ring around the finger
        val refSamples = FloatArray(32)
        var refCount = 0
        for (dy in -10..10 step 2) {
            for (dx in -10..10 step 2) {
                val distSq = dx * dx + dy * dy
                if (distSq in 45..110 && refCount < refSamples.size) {
                    val rx = (cx + dx).coerceIn(0, frame.width - 1)
                    val ry = (cy + dy).coerceIn(0, frame.height - 1)
                    refSamples[refCount++] = frame.luma[ry * frame.width + rx]
                }
            }
        }
        if (refCount == 0) return 0f
        refSamples.sort(0, refCount)
        val paperRef = refSamples[(refCount * 3) / 4].coerceAtLeast(0.24f)

        val nearDarkening = ((paperRef - nearMean) / paperRef).coerceIn(0f, 1f)
        val peakDarkening = ((paperRef - nearMin) / paperRef).coerceIn(0f, 1f)

        // Bright paper gap penalty: if a bright strip exists at 2..4 px while a dark shadow sits at 5..9 px -> hovering!
        val brightGapVisible = nearMax > paperRef * 0.85f && farMin < nearMax - 0.14f
        val gapPenalty = if (brightGapVisible) 0.32f else 0f

        return (peakDarkening * 0.50f + nearDarkening * 0.50f - gapPenalty).coerceIn(0f, 1f)
    }

    private fun requestPermissionsAndBind() {
        val hasCam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        val hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (hasCam) {
            bindCamera()
        }
        if (hasMic && micTriggerEnabled) {
            acousticMonitor.start(lifecycleScope)
        }
        if (!hasCam || !hasMic) {
            permissionLauncher.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO))
        }
    }

    private fun bindCamera() {
        val pv = previewView ?: return
        cameraPipeline.bind(this, pv, selectedLensId, isLocked)
    }

    private fun enterImmersiveMode() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        displayManager?.unregisterDisplayListener(displayListener)
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        partnerStream.disconnect()
        acousticMonitor.stop()
        cameraPipeline.release()
        handTracker.close()
        audioEngine.stop()
    }
}
