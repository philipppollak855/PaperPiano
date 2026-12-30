package com.example.paperpiano.camera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CaptureRequest
import android.util.Log
import android.util.Range
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.Camera2CameraControl
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.CaptureRequestOptions
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraInfo
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.abs

data class CameraLensOption(
    val id: String,
    val label: String,
    val cameraId: String?,
    val zoomRatio: Float = 1.0f,
    val macroMode: Boolean = false,
)

/**
 * Modul A: CameraX 1.6.2 Pipeline
 * - Erkennt automatisch alle nutzbaren Rückkameras (0.5x Ultraweit, 1.0x Hauptkamera, Makro, Tele)
 * - Wählt nur tatsächlich unterstützte FPS-Bereiche pro Sensor (verhindert schwarzes Bild bei Makro/0.5x)
 * - Bindet PreviewView beim Linsenwechsel sauber neu (sofortiges Neuladen des Kamerabilds)
 * - Unterstützt Fokus-/Belichtungs-Lock (AE/AF-Lock) sowie Makro-AF-Modus
 */
class CameraPipeline(
    private val context: Context,
    private val onFrame: (ImageProxy) -> Unit,
    private val onLensesDiscovered: (List<CameraLensOption>, String) -> Unit = { _, _ -> },
) {
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var activeCamera: Camera? = null
    private var activePreview: Preview? = null
    private var activeAnalysis: ImageAnalysis? = null
    private var cameraProvider: ProcessCameraProvider? = null
    private var activeOption: CameraLensOption = DEFAULT_MAIN_LENS
    private var cachedOptions: List<CameraLensOption> = listOf(DEFAULT_MAIN_LENS)

    @Volatile
    private var torchRequested: Boolean = false

    companion object {
        private const val TAG = "PaperPianoCamera"
        val DEFAULT_MAIN_LENS = CameraLensOption(
            id = "main",
            label = "1.0x Haupt",
            cameraId = null,
            zoomRatio = 1.0f,
            macroMode = false,
        )
    }

    @OptIn(ExperimentalCamera2Interop::class)
    fun bind(
        lifecycleOwner: LifecycleOwner,
        previewView: PreviewView,
        requestedLensId: String?,
        lockFocusAndExposure: Boolean,
    ) {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        providerFuture.addListener({
            try {
                val provider = providerFuture.get()
                cameraProvider = provider

                val discovered = discoverLensOptions(provider)
                cachedOptions = discovered

                val chosen = discovered.firstOrNull { it.id == requestedLensId }
                    ?: discovered.firstOrNull { it.id == "ultrawide" }
                    ?: discovered.firstOrNull()
                    ?: DEFAULT_MAIN_LENS
                activeOption = chosen

                // Cleanly detach old surface & analyzer before unbinding so the preview always reloads
                activeAnalysis?.clearAnalyzer()
                activePreview?.surfaceProvider = null
                provider.unbindAll()
                activeCamera = null

                previewView.post {
                    bindChosenLens(lifecycleOwner, previewView, provider, chosen, lockFocusAndExposure)
                    onLensesDiscovered(discovered, activeOption.id)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to initialize camera provider", e)
            }
        }, ContextCompat.getMainExecutor(context))
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun bindChosenLens(
        lifecycleOwner: LifecycleOwner,
        previewView: PreviewView,
        provider: ProcessCameraProvider,
        option: CameraLensOption,
        lockFocusAndExposure: Boolean,
    ) {
        val selector = buildSelectorForOption(option)

        val displayRot = previewView.display?.rotation ?: android.view.Surface.ROTATION_90

        val preview = Preview.Builder()
            .setTargetRotation(displayRot)
            .build()
            .also { it.surfaceProvider = previewView.surfaceProvider }

        val resolutionSelector = androidx.camera.core.resolutionselector.ResolutionSelector.Builder()
            .setResolutionStrategy(
                androidx.camera.core.resolutionselector.ResolutionStrategy(
                    android.util.Size(768, 432),
                    androidx.camera.core.resolutionselector.ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                )
            )
            .build()

        val analysis = ImageAnalysis.Builder()
            .setTargetRotation(displayRot)
            .setResolutionSelector(resolutionSelector)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .build()
            .also { useCase ->
                useCase.setAnalyzer(analysisExecutor) { proxy ->
                    onFrame(proxy)
                }
            }

        val boundCamera = try {
            provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
        } catch (e: Exception) {
            Log.w(TAG, "Binding lens '${option.label}' (${option.cameraId}) failed, falling back to default back camera", e)
            provider.unbindAll()
            activeOption = cachedOptions.firstOrNull { it.id == "main" } ?: DEFAULT_MAIN_LENS
            preview.surfaceProvider = previewView.surfaceProvider
            provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
        }

        activePreview = preview
        activeAnalysis = analysis
        activeCamera = boundCamera

        applyZoomRatio(boundCamera, activeOption.zoomRatio)
        applyCamera2Controls(boundCamera, lockFocusAndExposure, activeOption.macroMode)
        applyTorch(boundCamera, torchRequested)
    }

    fun setTorchEnabled(enabled: Boolean): Boolean {
        torchRequested = enabled
        val cam = activeCamera ?: return false
        return applyTorch(cam, enabled)
    }

    private fun applyTorch(camera: Camera, enabled: Boolean): Boolean {
        return runCatching {
            if (camera.cameraInfo.hasFlashUnit()) {
                camera.cameraControl.enableTorch(enabled)
                true
            } else {
                false
            }
        }.getOrDefault(false)
    }

    fun updateTargetRotation(surfaceRotation: Int) {
        activePreview?.targetRotation = surfaceRotation
        activeAnalysis?.targetRotation = surfaceRotation
    }

    private fun applyZoomRatio(camera: Camera, targetZoom: Float) {
        val zoomState = camera.cameraInfo.zoomState.value
        val minZoom = zoomState?.minZoomRatio ?: 1.0f
        val maxZoom = zoomState?.maxZoomRatio ?: 1.0f
        val clamped = targetZoom.coerceIn(minZoom, maxZoom)
        if (abs(clamped - (zoomState?.zoomRatio ?: 1.0f)) > 0.01f || targetZoom != 1.0f) {
            camera.cameraControl.setZoomRatio(clamped)
        }
    }

    @OptIn(ExperimentalCamera2Interop::class)
    fun setFocusAndExposureLock(locked: Boolean) {
        activeCamera?.let { applyCamera2Controls(it, locked, activeOption.macroMode) }
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun applyCamera2Controls(camera: Camera, lockAeAf: Boolean, macroMode: Boolean) {
        val info = Camera2CameraInfo.from(camera.cameraInfo)
        val builder = CaptureRequestOptions.Builder()
            .setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, lockAeAf)

        // Pick ONLY a target FPS range actually supported by THIS sensor (Macro/0.5x often cap at 30 FPS)
        val fpsRanges = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)
        val preferredFps = pickBestFpsRange(fpsRanges)
        if (preferredFps != null) {
            builder.setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, preferredFps)
        }

        // Pick a supported AF mode (respects Macro AF when available and avoids invalid AF requests)
        val afModes = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES) ?: IntArray(0)
        val desiredAfMode = when {
            lockAeAf && CaptureRequest.CONTROL_AF_MODE_OFF in afModes ->
                CaptureRequest.CONTROL_AF_MODE_OFF
            macroMode && CaptureRequest.CONTROL_AF_MODE_MACRO in afModes ->
                CaptureRequest.CONTROL_AF_MODE_MACRO
            macroMode && CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE in afModes ->
                CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE
            CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO in afModes ->
                CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO
            CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE in afModes ->
                CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE
            else -> null
        }
        if (desiredAfMode != null) {
            builder.setCaptureRequestOption(CaptureRequest.CONTROL_AF_MODE, desiredAfMode)
        }

        Camera2CameraControl.from(camera.cameraControl).setCaptureRequestOptions(builder.build())
    }

    private fun pickBestFpsRange(ranges: Array<Range<Int>>?): Range<Int>? {
        if (ranges.isNullOrEmpty()) return null
        // 1. Exact 60 FPS if supported by this lens
        ranges.firstOrNull { it.lower == 60 && it.upper == 60 }?.let { return it }
        // 2. Variable up to 60 FPS (e.g. [30, 60] or [15, 60])
        ranges.filter { it.upper >= 60 }.maxByOrNull { it.lower }?.let { return it }
        // 3. Best 30 FPS range (standard for Macro / Ultra-Wide sensors)
        ranges.firstOrNull { it.lower == 30 && it.upper == 30 }?.let { return it }
        return ranges.maxWithOrNull(compareBy<Range<Int>> { it.upper }.thenBy { it.lower })
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun buildSelectorForOption(option: CameraLensOption): CameraSelector {
        val targetId = option.cameraId ?: return CameraSelector.DEFAULT_BACK_CAMERA
        return CameraSelector.Builder()
            .addCameraFilter { candidates ->
                val exact = candidates.filter { Camera2CameraInfo.from(it).cameraId == targetId }
                if (exact.isNotEmpty()) exact else candidates.take(1)
            }
            .build()
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun discoverLensOptions(provider: ProcessCameraProvider): List<CameraLensOption> {
        val rearInfos = provider.availableCameraInfos.filter { info ->
            val facing = Camera2CameraInfo.from(info)
                .getCameraCharacteristic(CameraCharacteristics.LENS_FACING)
            facing == CameraCharacteristics.LENS_FACING_BACK
        }
        if (rearInfos.isEmpty()) return listOf(DEFAULT_MAIN_LENS)

        data class RearLensMeta(
            val info: CameraInfo,
            val cameraId: String,
            val focalMm: Float,
            val eq35Mm: Float,
            val minFocusDiopters: Float,
            val minZoom: Float,
            val supportsMacroAf: Boolean,
        )

        val metas = rearInfos.map { info ->
            val c2 = Camera2CameraInfo.from(info)
            val id = c2.cameraId
            val focal = c2.getCameraCharacteristic(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
                ?.minOrNull() ?: 4.5f
            val sensorW = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE)
                ?.width?.takeIf { it > 0.5f } ?: 6.4f
            val eq35 = focal * (36.0f / sensorW)
            val minFocus = c2.getCameraCharacteristic(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
            val minZoom = info.zoomState.value?.minZoomRatio ?: 1.0f
            val afModes = c2.getCameraCharacteristic(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES) ?: IntArray(0)
            RearLensMeta(
                info = info,
                cameraId = id,
                focalMm = focal,
                eq35Mm = eq35,
                minFocusDiopters = minFocus,
                minZoom = minZoom,
                supportsMacroAf = CaptureRequest.CONTROL_AF_MODE_MACRO in afModes,
            )
        }

        val options = mutableListOf<CameraLensOption>()
        val mainMeta = metas.first()

        // 1. Ultra-Wide 0.5x: either via logical multi-camera zoom (< 0.95x) or dedicated widest rear sensor
        val dedicatedUltraWide = metas.drop(1).filter { it.eq35Mm < 20.5f }.minByOrNull { it.eq35Mm }
        when {
            mainMeta.minZoom < 0.95f -> {
                val labelZoom = String.format("%.1fx", mainMeta.minZoom)
                options.add(
                    CameraLensOption(
                        id = "ultrawide",
                        label = "$labelZoom Ultraweit",
                        cameraId = mainMeta.cameraId,
                        zoomRatio = mainMeta.minZoom,
                        macroMode = false,
                    )
                )
            }
            dedicatedUltraWide != null -> {
                options.add(
                    CameraLensOption(
                        id = "ultrawide",
                        label = "0.5x Ultraweit",
                        cameraId = dedicatedUltraWide.cameraId,
                        zoomRatio = 1.0f,
                        macroMode = false,
                    )
                )
            }
        }

        // 2. Main 1.0x camera
        options.add(
            CameraLensOption(
                id = "main",
                label = "1.0x Hauptkamera",
                cameraId = mainMeta.cameraId,
                zoomRatio = 1.0f,
                macroMode = false,
            )
        )

        // 3. Dedicated Macro lens (high minimum focus diopters >= 10, i.e. <= 10cm, or separate secondary close-focus lens)
        val dedicatedMacro = metas
            .filter { it.cameraId != mainMeta.cameraId && it.cameraId != dedicatedUltraWide?.cameraId }
            .maxByOrNull { it.minFocusDiopters }
            ?.takeIf { it.minFocusDiopters >= 8.0f || it.focalMm <= 2.6f }

        if (dedicatedMacro != null) {
            options.add(
                CameraLensOption(
                    id = "macro",
                    label = "Makro-Linse",
                    cameraId = dedicatedMacro.cameraId,
                    zoomRatio = 1.0f,
                    macroMode = true,
                )
            )
        } else {
            // Fallback Macro mode using the rear lens with closest focus (often Ultra-Wide with AF or Main with MACRO AF)
            val macroCapable = metas.maxByOrNull { it.minFocusDiopters } ?: mainMeta
            val useWideZoom = macroCapable.cameraId == mainMeta.cameraId && mainMeta.minZoom < 0.95f && !mainMeta.supportsMacroAf
            options.add(
                CameraLensOption(
                    id = "macro",
                    label = "Makro (Nah)",
                    cameraId = macroCapable.cameraId,
                    zoomRatio = if (useWideZoom) mainMeta.minZoom else 1.0f,
                    macroMode = true,
                )
            )
        }

        // 4. Any additional distinct physical rear lenses exposed by CameraX (e.g. Tele / extra lenses)
        val usedCameraIds = options.mapNotNull { it.cameraId }.toSet()
        metas.filter { it.cameraId !in usedCameraIds }.forEach { extra ->
            val role = when {
                extra.eq35Mm >= 48f -> "Tele"
                extra.minFocusDiopters >= 10f -> "Makro"
                extra.eq35Mm < 20.5f -> "Weitwinkel"
                else -> "Linse"
            }
            options.add(
                CameraLensOption(
                    id = "cam_${extra.cameraId}",
                    label = "$role #${extra.cameraId} (${"%.1f".format(extra.focalMm)}mm)",
                    cameraId = extra.cameraId,
                    zoomRatio = 1.0f,
                    macroMode = role == "Makro",
                )
            )
        }

        return options
    }

    fun release() {
        activeAnalysis?.clearAnalyzer()
        activePreview?.surfaceProvider = null
        cameraProvider?.unbindAll()
        analysisExecutor.shutdown()
    }
}
