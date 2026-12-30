package com.example.paperpiano.network

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.OutputStream
import java.net.Socket
import java.net.URI
import java.security.SecureRandom
import android.util.Base64

/**
 * Modul F (Optional): Partner-Computer LAN Bridge
 * Streamt NoteOn / NoteOff / Sustain-Events in Echtzeit per WebSocket (RFC 6455)
 * an einen Partner-PC im selben WLAN für Falling-Notes-Visualisierung & externe SoundFont-Ausgabe.
 */
class PartnerStreamClient {
    private val sendQueue = Channel<String>(capacity = 256)
    private var job: Job? = null

    @Volatile
    var isConnected: Boolean = false
        private set

    fun connect(scope: CoroutineScope, wsUrl: String) {
        disconnect()
        job = scope.launch(Dispatchers.IO) {
            try {
                val uri = URI(wsUrl)
                val host = uri.host ?: return@launch
                val port = if (uri.port > 0) uri.port else 8765
                val path = if (uri.path.isNullOrEmpty()) "/" else uri.path

                Socket(host, port).use { socket ->
                    socket.tcpNoDelay = true
                    val out = socket.getOutputStream()
                    val input = socket.getInputStream().bufferedReader()

                    val keyBytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
                    val secKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP)

                    val handshake = buildString {
                        append("GET $path HTTP/1.1\r\n")
                        append("Host: $host:$port\r\n")
                        append("Upgrade: websocket\r\n")
                        append("Connection: Upgrade\r\n")
                        append("Sec-WebSocket-Key: $secKey\r\n")
                        append("Sec-WebSocket-Version: 13\r\n\r\n")
                    }
                    out.write(handshake.toByteArray(Charsets.UTF_8))
                    out.flush()

                    // Read HTTP 101 Switching Protocols response headers
                    val statusLine = input.readLine() ?: return@use
                    if (!statusLine.contains("101")) return@use
                    while (true) {
                        val line = input.readLine() ?: break
                        if (line.isEmpty()) break
                    }

                    isConnected = true
                    for (payload in sendQueue) {
                        if (!isActive) break
                        writeMaskedTextFrame(out, payload)
                    }
                }
            } catch (_: Throwable) {
                // Connection closed or unreachable
            } finally {
                isConnected = false
            }
        }
    }

    fun sendNoteOn(midi: Int, velocity: Float) {
        if (!isConnected) return
        sendQueue.trySend("""{"type":"noteOn","midi":$midi,"velocity":$velocity,"timestampMs":${System.currentTimeMillis()}}""")
    }

    fun sendNoteOff(midi: Int) {
        if (!isConnected) return
        sendQueue.trySend("""{"type":"noteOff","midi":$midi,"timestampMs":${System.currentTimeMillis()}}""")
    }

    fun sendSustain(enabled: Boolean) {
        if (!isConnected) return
        sendQueue.trySend("""{"type":"sustain","enabled":$enabled}""")
    }

    fun disconnect() {
        isConnected = false
        job?.cancel()
        job = null
    }

    private fun writeMaskedTextFrame(out: OutputStream, text: String) {
        val data = text.toByteArray(Charsets.UTF_8)
        val mask = ByteArray(4).also { SecureRandom().nextBytes(it) }
        out.write(0x81) // FIN + text opcode
        when {
            data.size <= 125 -> out.write(0x80 or data.size)
            data.size <= 65535 -> {
                out.write(0x80 or 126)
                out.write((data.size shr 8) and 0xFF)
                out.write(data.size and 0xFF)
            }
            else -> return
        }
        out.write(mask)
        val masked = ByteArray(data.size) { i -> (data[i].toInt() xor mask[i % 4].toInt()).toByte() }
        out.write(masked)
        out.flush()
    }
}
