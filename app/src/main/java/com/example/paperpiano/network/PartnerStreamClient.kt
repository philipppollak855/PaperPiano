package com.example.paperpiano.network

import android.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.SecureRandom
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

enum class PartnerLinkState {
    IDLE,
    CONNECTING,
    WAITING_PC,
    PAIRED,
    ERROR,
}

/**
 * Modul F: Absturzsichere Partner-Computer Kopplung per 5-stelligem Code (HTTPS/Netlify-kompatibel)
 * - Strikte Timeouts, SNI-fähiger TLS-Socket und sofortiges Schließen beim Trennen
 * - Strukturierte Coroutines (keine verwaisten Reader-/Ping-Jobs)
 * - Sicheres RFC-6455 WebSocket-Framing mit Längenbegrenzung & PING/PONG/CLOSE-Behandlung
 * - Non-blocking DROP_OLDEST-Sendekanal, damit MIDI-Streaming niemals blockiert oder abstürzt
 */
class PartnerStreamClient {
    private val random = SecureRandom()
    private val senderId = "pp_android_${100000 + random.nextInt(900000)}"

    @Volatile
    private var activeSendQueue: Channel<String>? = null

    @Volatile
    private var activeSocket: Socket? = null

    private var sessionJob: Job? = null
    private var topic: String = ""

    @Volatile
    var pairingCode: String = ""
        private set

    @Volatile
    var linkState: PartnerLinkState = PartnerLinkState.IDLE
        private set

    val isConnected: Boolean
        get() = linkState == PartnerLinkState.WAITING_PC || linkState == PartnerLinkState.PAIRED

    private val brokers = listOf(
        Triple("broker.emqx.io", 8084, "/mqtt"),
        Triple("broker.hivemq.com", 8884, "/mqtt"),
    )

    companion object {
        private const val CONNECT_TIMEOUT_MS = 8_000
        private const val READ_TIMEOUT_MS = 65_000
        private const val MAX_WS_PAYLOAD_BYTES = 131_072
    }

    fun startPairing(
        scope: CoroutineScope,
        onStateChange: (PartnerLinkState, String) -> Unit,
        onRemoteCommand: (String) -> Unit = {},
    ): String {
        disconnect()
        val code = (10000 + random.nextInt(90000)).toString()
        pairingCode = code
        topic = "paperpiano/v1/room/$code"
        val queue = Channel<String>(capacity = 128, onBufferOverflow = BufferOverflow.DROP_OLDEST)
        activeSendQueue = queue
        updateState(PartnerLinkState.CONNECTING, onStateChange)

        sessionJob = scope.launch(Dispatchers.IO) {
            var connectedOnce = false
            for ((host, port, path) in brokers) {
                if (!isActive) break
                try {
                    runWssMqttSession(host, port, path, code, queue, onStateChange, onRemoteCommand)
                    connectedOnce = true
                    break
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    closeActiveSocketSafely()
                    // Try fallback WSS broker if primary fails
                }
            }
            closeActiveSocketSafely()
            if (isActive && linkState != PartnerLinkState.IDLE) {
                updateState(if (connectedOnce) PartnerLinkState.IDLE else PartnerLinkState.ERROR, onStateChange)
            }
        }
        return code
    }

    private suspend fun runWssMqttSession(
        host: String,
        port: Int,
        path: String,
        code: String,
        queue: Channel<String>,
        onStateChange: (PartnerLinkState, String) -> Unit,
        onRemoteCommand: (String) -> Unit,
    ) {
        val plainSocket = Socket()
        plainSocket.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS)

        val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val sslSocket = (factory.createSocket(plainSocket, host, port, true) as SSLSocket).apply {
            tcpNoDelay = true
            soTimeout = READ_TIMEOUT_MS
            startHandshake()
        }
        activeSocket = sslSocket

        sslSocket.use { tls ->
            val out = tls.outputStream
            val input = tls.inputStream

            val keyBytes = ByteArray(16).also { random.nextBytes(it) }
            val secKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP)
            val handshake = buildString {
                append("GET $path HTTP/1.1\r\n")
                append("Host: $host:$port\r\n")
                append("Upgrade: websocket\r\n")
                append("Connection: Upgrade\r\n")
                append("Sec-WebSocket-Key: $secKey\r\n")
                append("Sec-WebSocket-Protocol: mqtt\r\n")
                append("Sec-WebSocket-Version: 13\r\n\r\n")
            }
            out.write(handshake.toByteArray(Charsets.UTF_8))
            out.flush()

            val statusLine = readHttpLine(input) ?: throw IllegalStateException("No HTTP response")
            if (!statusLine.contains("101")) throw IllegalStateException("WS upgrade failed: $statusLine")
            var headerGuard = 0
            while (headerGuard++ < 64) {
                val line = readHttpLine(input) ?: break
                if (line.isEmpty()) break
            }

            // MQTT 3.1.1 CONNECT + SUBSCRIBE to room topic + initial hello handshake
            synchronized(out) {
                writeMaskedFrame(out, 0x82, buildMqttConnectPacket(senderId, 45))
                writeMaskedFrame(out, 0x82, buildMqttSubscribePacket(1, topic))
                val hello = """{"type":"hello","role":"android","code":"$code","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
                writeMaskedFrame(out, 0x82, buildMqttPublishPacket(topic, hello))
            }
            updateState(PartnerLinkState.WAITING_PC, onStateChange)

            // Structured concurrency: reader, keepalive, and writer share lifecycle cleanly
            coroutineScope {
                val readerJob = launch(Dispatchers.IO) {
                    try {
                        while (isActive) {
                            val frame = readWsFramePayload(input, out) ?: break
                            if (frame.isEmpty()) continue
                            val payloads = extractMqttPublishPayloads(frame)
                            for (json in payloads) {
                                if (json.contains(senderId)) continue
                                if (json.contains("\"type\":\"hello\"")) {
                                    val ack = """{"type":"ack","role":"android","code":"$code","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
                                    synchronized(out) {
                                        writeMaskedFrame(out, 0x82, buildMqttPublishPacket(topic, ack))
                                    }
                                    updateState(PartnerLinkState.PAIRED, onStateChange)
                                } else if (json.contains("\"type\":\"ack\"")) {
                                    updateState(PartnerLinkState.PAIRED, onStateChange)
                                } else if (json.contains("\"type\":\"remoteCmd\"")) {
                                    runCatching { onRemoteCommand(json) }
                                }
                            }
                        }
                    } catch (_: Throwable) {
                        // Socket closed or timed out
                    } finally {
                        queue.close()
                    }
                }

                val pingJob = launch(Dispatchers.IO) {
                    try {
                        while (isActive) {
                            delay(25_000L)
                            synchronized(out) {
                                writeMaskedFrame(out, 0x82, byteArrayOf(0xC0.toByte(), 0x00))
                            }
                        }
                    } catch (_: Throwable) {
                        // Connection ended
                    }
                }

                try {
                    for (json in queue) {
                        synchronized(out) {
                            writeMaskedFrame(out, 0x82, buildMqttPublishPacket(topic, json))
                        }
                    }
                } catch (_: Throwable) {
                    // Writer interrupted or socket closed
                } finally {
                    readerJob.cancel()
                    pingJob.cancel()
                    closeActiveSocketSafely()
                }
            }
        }
    }

    private fun updateState(
        next: PartnerLinkState,
        onStateChange: (PartnerLinkState, String) -> Unit,
    ) {
        linkState = next
        runCatching { onStateChange(next, pairingCode) }
    }

    private fun enqueueSafely(payload: String) {
        if (!isConnected) return
        runCatching { activeSendQueue?.trySend(payload) }
    }

    fun sendNoteOn(midi: Int, velocity: Float) {
        val safeVel = if (velocity.isFinite()) velocity.coerceIn(0f, 1f) else 0.7f
        enqueueSafely(
            """{"type":"noteOn","midi":$midi,"velocity":$safeVel,"senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendNoteOff(midi: Int) {
        enqueueSafely(
            """{"type":"noteOff","midi":$midi,"senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendAllNotesOff() {
        enqueueSafely(
            """{"type":"allNotesOff","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendSustain(enabled: Boolean) {
        enqueueSafely("""{"type":"sustain","enabled":$enabled,"senderId":"$senderId"}""")
    }

    fun sendCalibState(jsonBodyWithoutClosingBrace: String) {
        enqueueSafely("""$jsonBodyWithoutClosingBrace,"senderId":"$senderId"}""")
    }

    fun disconnect() {
        linkState = PartnerLinkState.IDLE
        pairingCode = ""
        runCatching { activeSendQueue?.close() }
        activeSendQueue = null
        closeActiveSocketSafely()
        sessionJob?.cancel()
        sessionJob = null
    }

    private fun closeActiveSocketSafely() {
        val sock = activeSocket
        activeSocket = null
        if (sock != null) {
            runCatching { sock.close() }
        }
    }

    // --- Minimal MQTT 3.1.1 & RFC 6455 Binary Framing Helpers ---

    private fun encodeRemainingLength(length: Int, out: ByteArrayOutputStream) {
        var x = length
        do {
            var digit = x % 128
            x /= 128
            if (x > 0) digit = digit or 0x80
            out.write(digit)
        } while (x > 0)
    }

    private fun writeUtf8(str: String, out: ByteArrayOutputStream) {
        val b = str.toByteArray(Charsets.UTF_8)
        out.write((b.size shr 8) and 0xFF)
        out.write(b.size and 0xFF)
        out.write(b)
    }

    private fun buildMqttConnectPacket(clientId: String, keepAliveSec: Int): ByteArray {
        val body = ByteArrayOutputStream()
        writeUtf8("MQTT", body)
        body.write(0x04) // MQTT 3.1.1
        body.write(0x02) // Clean session
        body.write((keepAliveSec shr 8) and 0xFF)
        body.write(keepAliveSec and 0xFF)
        writeUtf8(clientId, body)
        val payload = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x10)
        encodeRemainingLength(payload.size, pkt)
        pkt.write(payload)
        return pkt.toByteArray()
    }

    private fun buildMqttSubscribePacket(packetId: Int, topicFilter: String): ByteArray {
        val body = ByteArrayOutputStream()
        body.write((packetId shr 8) and 0xFF)
        body.write(packetId and 0xFF)
        writeUtf8(topicFilter, body)
        body.write(0x00) // QoS 0
        val payload = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x82)
        encodeRemainingLength(payload.size, pkt)
        pkt.write(payload)
        return pkt.toByteArray()
    }

    private fun buildMqttPublishPacket(topicName: String, text: String): ByteArray {
        val body = ByteArrayOutputStream()
        writeUtf8(topicName, body)
        body.write(text.toByteArray(Charsets.UTF_8))
        val payload = body.toByteArray()
        val pkt = ByteArrayOutputStream()
        pkt.write(0x30) // PUBLISH QoS 0
        encodeRemainingLength(payload.size, pkt)
        pkt.write(payload)
        return pkt.toByteArray()
    }

    private fun writeMaskedFrame(out: OutputStream, firstByte: Int, data: ByteArray) {
        if (data.size > MAX_WS_PAYLOAD_BYTES) return
        val mask = ByteArray(4).also { random.nextBytes(it) }
        out.write(firstByte)
        when {
            data.size <= 125 -> out.write(0x80 or data.size)
            data.size <= 65535 -> {
                out.write(0x80 or 126)
                out.write((data.size shr 8) and 0xFF)
                out.write(data.size and 0xFF)
            }
            else -> {
                out.write(0x80 or 127)
                val len64 = data.size.toLong()
                for (shift in 56 downTo 0 step 8) {
                    out.write(((len64 shr shift) and 0xFFL).toInt())
                }
            }
        }
        out.write(mask)
        val masked = ByteArray(data.size) { i -> (data[i].toInt() xor mask[i % 4].toInt()).toByte() }
        out.write(masked)
        out.flush()
    }

    private fun readHttpLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        while (buf.size() < 4096) {
            val b = input.read()
            if (b == -1) return if (buf.size() == 0) null else buf.toString("UTF-8")
            if (b == '\n'.code) break
            if (b != '\r'.code) buf.write(b)
        }
        return buf.toString("UTF-8")
    }

    private fun readExact(input: InputStream, len: Int): ByteArray? {
        if (len < 0 || len > MAX_WS_PAYLOAD_BYTES) return null
        if (len == 0) return ByteArray(0)
        val out = ByteArray(len)
        var offset = 0
        while (offset < len) {
            val n = input.read(out, offset, len - offset)
            if (n <= 0) return null
            offset += n
        }
        return out
    }

    private fun readWsFramePayload(input: InputStream, out: OutputStream): ByteArray? {
        while (true) {
            val b0 = input.read()
            val b1 = input.read()
            if (b0 == -1 || b1 == -1) return null
            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var lenLong = (b1 and 0x7F).toLong()
            if (lenLong == 126L) {
                val ext = readExact(input, 2) ?: return null
                lenLong = (((ext[0].toInt() and 0xFF) shl 8) or (ext[1].toInt() and 0xFF)).toLong()
            } else if (lenLong == 127L) {
                val ext = readExact(input, 8) ?: return null
                var v = 0L
                for (i in 0 until 8) {
                    v = (v shl 8) or (ext[i].toLong() and 0xFFL)
                }
                lenLong = v
            }
            if (lenLong < 0L || lenLong > MAX_WS_PAYLOAD_BYTES.toLong()) return null
            val len = lenLong.toInt()
            val mask = if (masked) readExact(input, 4) else null
            val payload = readExact(input, len) ?: return null
            if (mask != null) {
                for (i in payload.indices) {
                    payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                }
            }
            when (opcode) {
                0x08 -> return null // CLOSE
                0x09 -> {
                    // PING -> reply PONG
                    runCatching {
                        synchronized(out) {
                            writeMaskedFrame(out, 0x8A, payload)
                        }
                    }
                    continue
                }
                0x0A -> continue // PONG
                else -> return payload
            }
        }
    }

    private fun extractMqttPublishPayloads(buf: ByteArray): List<String> {
        val list = mutableListOf<String>()
        var offset = 0
        while (offset < buf.size) {
            val header = buf[offset++].toInt() and 0xFF
            val type = (header shr 4) and 0x0F
            var multiplier = 1
            var remLen = 0
            var bytesRead = 0
            while (offset < buf.size && bytesRead < 4) {
                val digit = buf[offset++].toInt() and 0xFF
                remLen += (digit and 0x7F) * multiplier
                multiplier *= 128
                bytesRead++
                if ((digit and 0x80) == 0) break
            }
            if (remLen < 0 || offset + remLen > buf.size) break
            val start = offset
            val end = offset + remLen
            offset = end
            if (type == 3 && remLen >= 2) {
                val qos = (header shr 1) and 0x03
                val topicLen = ((buf[start].toInt() and 0xFF) shl 8) or (buf[start + 1].toInt() and 0xFF)
                val payloadStart = start + 2 + topicLen + if (qos > 0) 2 else 0
                if (payloadStart in start..end) {
                    list.add(String(buf, payloadStart, end - payloadStart, Charsets.UTF_8))
                }
            }
        }
        return list
    }
}
