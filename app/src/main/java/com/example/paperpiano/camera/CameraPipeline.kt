package com.example.paperpiano.camera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CaptureRequest
import android.util.Range
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.Camera2CameraControl
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.CaptureRequestOptions
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Modul A: CameraX 1.6.2 Pipeline
 * - Bevorzugt 60 FPS (Feature Group / CaptureRequest AE Target FPS)
 * - Wählt optional die Rückkamera mit der kleinsten Brennweite (0.5x Ultraweitwinkel)
 * - Unterstützt Fokus- & Belichtungs-Lock (AE/AF-Lock) gegen Pumpen durch Hände
 * - ImageAnalysis mit STRATEGY_KEEP_ONLY_LATEST für minimale Latenz
 */
class CameraPipeline(
    private val context: Context,
    private val onFrame: (ImageProxy) -> Unit,
) {
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var activeCamera: Camera? = null
    private var cameraProvider: ProcessCameraProvider? = null

    @OptIn(ExperimentalCamera2Interop::class)
    fun bind(
        lifecycleOwner: LifecycleOwner,
        surfaceProvider: Preview.SurfaceProvider,
        useUltraWide: Boolean,
        lockFocusAndExposure: Boolean,
    ) {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        providerFuture.addListener({
            val provider = providerFuture.get()
            cameraProvider = provider
            provider.unbindAll()

            val selector = selectRearCamera(provider, useUltraWide)

            val preview = Preview.Builder()
                .build()
                .also { it.surfaceProvider = surfaceProvider }

            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                .build()
                .also { useCase ->
                    useCase.setAnalyzer(analysisExecutor) { proxy ->
                        onFrame(proxy)
                    }
                }

            val camera = provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
            activeCamera = camera
            applyCamera2Controls(camera, lockFocusAndExposure)
        }, ContextCompat.getMainExecutor(context))
    }

    @OptIn(ExperimentalCamera2Interop::class)
    fun setFocusAndExposureLock(locked: Boolean) {
        activeCamera?.let { applyCamera2Controls(it, locked) }
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun applyCamera2Controls(camera: Camera, lockAeAf: Boolean) {
        val control = Camera2CameraControl.from(camera.cameraControl)
        val options = CaptureRequestOptions.Builder()
            .setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(60, 60))
            .setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, lockAeAf)
            .setCaptureRequestOption(
                CaptureRequest.CONTROL_AF_MODE,
                if (lockAeAf) CaptureRequest.CONTROL_AF_MODE_OFF
                else CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO
            )
            .build()
        control.setCaptureRequestOptions(options)
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun selectRearCamera(
        provider: ProcessCameraProvider,
        preferUltraWide: Boolean,
    ): CameraSelector {
        if (!preferUltraWide) return CameraSelector.DEFAULT_BACK_CAMERA

        val rearInfos = provider.availableCameraInfos.filter { info ->
            val facing = Camera2CameraInfo.from(info)
                .getCameraCharacteristic(CameraCharacteristics.LENS_FACING)
            facing == CameraCharacteristics.LENS_FACING_BACK
        }

        val widestInfo = rearInfos.minByOrNull { info ->
            val focals = Camera2CameraInfo.from(info)
                .getCameraCharacteristic(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
            focals?.minOrNull() ?: Float.MAX_VALUE
        } ?: return CameraSelector.DEFAULT_BACK_CAMERA

        val targetId = Camera2CameraInfo.from(widestInfo).cameraId
        return CameraSelector.Builder()
            .addCameraFilter { candidates ->
                candidates.filter { Camera2CameraInfo.from(it).cameraId == targetId }
            }
            .build()
    }

    fun release() {
        cameraProvider?.unbindAll()
        analysisExecutor.shutdown()
    }
}
