package com.example.paperpiano

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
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
import com.example.paperpiano.audio.NativeAudioEngine
import com.example.paperpiano.camera.CameraPipeline
import com.example.paperpiano.logic.FingerKeyboardSample
import com.example.paperpiano.logic.KeyboardMapper
import com.example.paperpiano.logic.NoteEvent
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.network.PartnerStreamClient
import com.example.paperpiano.ui.PaperPianoHud
import com.example.paperpiano.vision.ArucoHomography
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.HandTracker
import org.opencv.android.OpenCVLoader
import org.opencv.android.Utils
import org.opencv.core.Mat
import org.opencv.imgproc.Imgproc

class MainActivity : ComponentActivity() {
    private val audioEngine = NativeAudioEngine()
    private val acousticMonitor = AcousticTapMonitor()
    private val keyboardMapper = KeyboardMapper()
    private val partnerStream = PartnerStreamClient()
    private lateinit var arucoHomography: ArucoHomography
    private lateinit var handTracker: HandTracker
    private lateinit var cameraPipeline: CameraPipeline

    private var presetsState by mutableStateOf(NativeAudioEngine.GM_QUICK_PRESETS)
    private var selectedPresetIdx by mutableIntStateOf(0)
    private var isLocked by mutableStateOf(false)
    private var useUltraWide by mutableStateOf(true)
    private var micTriggerEnabled by mutableStateOf(false)
    private var sustainEnabled by mutableStateOf(false)
    private var sensitivity by mutableFloatStateOf(0.65f)
    private var fps by mutableIntStateOf(60)
    private var activeMidiNotes by mutableStateOf<Set<Int>>(emptySet())
    private var latestFingertips by mutableStateOf<List<FingertipPoint>>(emptyList())
    private var quadCorners by mutableStateOf<List<com.example.paperpiano.vision.Point2f>>(emptyList())
    private var partnerLinkState by mutableStateOf(PartnerLinkState.IDLE)
    private var partnerCode by mutableStateOf("")

    private var frameCounter = 0
    private var lastFpsWindowMs = System.currentTimeMillis()
    private var previewView: PreviewView? = null

    private val sf2PickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            val loaded = audioEngine.loadSoundFontFromUri(this, uri)
            if (!loaded.isNullOrEmpty()) {
                presetsState = loaded
                selectedPresetIdx = 0
                audioEngine.setPreset(0)
            }
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { granted ->
        if (granted[Manifest.permission.CAMERA] == true) {
            bindCamera()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enterImmersiveMode()
        OpenCVLoader.initLocal()

        arucoHomography = ArucoHomography()
        quadCorners = arucoHomography.corners
        audioEngine.start()
        audioEngine.loadPersistedOrBundledSoundFont(this)?.let { restoredPresets ->
            if (restoredPresets.isNotEmpty()) {
                presetsState = restoredPresets
                selectedPresetIdx = 0
                audioEngine.setPreset(0)
            }
        }

        handTracker = HandTracker(this) { tips ->
            latestFingertips = tips
            val mappedSamples = tips.mapNotNull { tip ->
                val kbPt = arucoHomography.screenToKeyboard(tip.xNorm, tip.yNorm) ?: return@mapNotNull null
                FingerKeyboardSample(tip.fingerId, kbPt.x, kbPt.y, -tip.zDepth, tip.timestampMs)
            }
            val events = keyboardMapper.processFrame(mappedSamples, acousticMonitor.latestPeak)
            val updatedActive = activeMidiNotes.toMutableSet()
            for (ev in events) {
                when (ev) {
                    is NoteEvent.NoteOn -> {
                        audioEngine.noteOn(ev.midi, ev.velocity)
                        partnerStream.sendNoteOn(ev.midi, ev.velocity)
                        updatedActive.add(ev.midi)
                    }
                    is NoteEvent.NoteOff -> {
                        audioEngine.noteOff(ev.midi)
                        partnerStream.sendNoteOff(ev.midi)
                        updatedActive.remove(ev.midi)
                    }
                }
            }
            activeMidiNotes = updatedActive
        }

        cameraPipeline = CameraPipeline(this) { imageProxy ->
            val bitmap = imageProxy.toBitmap()
            val ts = System.currentTimeMillis()
            if (!arucoHomography.isLocked) {
                val rgba = Mat()
                val gray = Mat()
                Utils.bitmapToMat(bitmap, rgba)
                Imgproc.cvtColor(rgba, gray, Imgproc.COLOR_RGBA2GRAY)
                if (arucoHomography.detectAndUpdate(gray, bitmap.width, bitmap.height)) {
                    quadCorners = arucoHomography.corners
                }
                rgba.release()
                gray.release()
            }
            handTracker.detectAsync(bitmap, ts)
            imageProxy.close()

            frameCounter++
            if (ts - lastFpsWindowMs >= 1000L) {
                fps = frameCounter
                frameCounter = 0
                lastFpsWindowMs = ts
            }
        }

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
                onImportSf2 = { sf2PickerLauncher.launch(arrayOf("*/*")) },
                isLocked = isLocked,
                onToggleLock = {
                    isLocked = !isLocked
                    arucoHomography.isLocked = isLocked
                    cameraPipeline.setFocusAndExposureLock(isLocked)
                },
                useUltraWide = useUltraWide,
                onToggleUltraWide = {
                    useUltraWide = !useUltraWide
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
                onDragCorner = { index, pt ->
                    val mutable = quadCorners.toMutableList()
                    mutable[index] = pt
                    arucoHomography.updateManualCorners(mutable)
                    quadCorners = arucoHomography.corners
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
                            previewView = view
                            requestPermissionsAndBind()
                        }
                    },
                )
            }
        }
    }

    private fun requestPermissionsAndBind() {
        val hasCam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (hasCam) {
            bindCamera()
        } else {
            permissionLauncher.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO))
        }
    }

    private fun bindCamera() {
        val pv = previewView ?: return
        cameraPipeline.bind(this, pv.surfaceProvider, useUltraWide, isLocked)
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
        partnerStream.disconnect()
        acousticMonitor.stop()
        cameraPipeline.release()
        handTracker.close()
        audioEngine.stop()
    }
}
