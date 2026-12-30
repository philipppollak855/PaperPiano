package com.example.paperpiano.network

import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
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
 * Modul F: Partner-Computer Kopplung per 5-stelligem Code (HTTPS/Netlify-kompatibel)
 *
 * Ablauf:
 * 1. Android-App erzeugt einen 5-stelligen Code (z. B. 48291) und verbindet sich per
 *    TLS-WebSocket (WSS, MQTT 3.1.1) mit dem Raum `paperpiano/v1/room/48291`.
 * 2. Auf dem Partner-PC (z. B. auf Netlify deployed) gibt der Nutzer den 5-stelligen Code ein.
 * 3. Beide Geräte tauschen `hello` / `ack` aus (Handshake) -> Status wechselt auf PAIRED.
 * 4. Ab sofort werden alle NoteOn / NoteOff / Sustain-Events in Echtzeit gestreamt.
 */
class PartnerStreamClient {
    private val sendQueue = Channel<String>(capacity = 256)
    private val random = SecureRandom()
    private val senderId = "pp_android_${100000 + random.nextInt(900000)}"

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

    fun startPairing(
        scope: CoroutineScope,
        onStateChange: (PartnerLinkState, String) -> Unit,
    ): String {
        disconnect()
        val code = (10000 + random.nextInt(90000)).toString()
        pairingCode = code
        topic = "paperpiano/v1/room/$code"
        updateState(PartnerLinkState.CONNECTING, onStateChange)

        sessionJob = scope.launch(Dispatchers.IO) {
            var connectedOnce = false
            for ((host, port, path) in brokers) {
                if (!isActive) break
                try {
                    runWssMqttSession(host, port, path, code, onStateChange)
                    connectedOnce = true
                    break
                } catch (_: Throwable) {
                    // Try fallback WSS broker if primary fails
                }
            }
            if (!connectedOnce && isActive) {
                updateState(PartnerLinkState.ERROR, onStateChange)
            }
        }
        return code
    }

    private suspend fun runWssMqttSession(
        host: String,
        port: Int,
        path: String,
        code: String,
        onStateChange: (PartnerLinkState, String) -> Unit,
    ) {
        val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val socket = (factory.createSocket(host, port) as SSLSocket).apply {
            tcpNoDelay = true
            soTimeout = 0
            startHandshake()
        }

        socket.use { tls ->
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
            while (true) {
                val line = readHttpLine(input) ?: break
                if (line.isEmpty()) break
            }

            // MQTT 3.1.1 CONNECT + SUBSCRIBE to room topic + initial hello handshake
            synchronized(out) {
                writeMaskedBinaryFrame(out, buildMqttConnectPacket(senderId, 45))
                writeMaskedBinaryFrame(out, buildMqttSubscribePacket(1, topic))
                val hello = """{"type":"hello","role":"android","code":"$code","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
                writeMaskedBinaryFrame(out, buildMqttPublishPacket(topic, hello))
            }
            updateState(PartnerLinkState.WAITING_PC, onStateChange)

            // Reader coroutine for Partner-PC hello/ack handshake frames
            val readerScope = kotlinx.coroutines.CoroutineScope(Dispatchers.IO)
            val readerJob = readerScope.launch {
                try {
                    while (isActive) {
                        val frame = readWsFramePayload(input) ?: break
                        val payloads = extractMqttPublishPayloads(frame)
                        for (json in payloads) {
                            if (json.contains(senderId)) continue
                            if (json.contains("\"type\":\"hello\"")) {
                                val ack = """{"type":"ack","role":"android","code":"$code","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
                                synchronized(out) {
                                    writeMaskedBinaryFrame(out, buildMqttPublishPacket(topic, ack))
                                }
                                updateState(PartnerLinkState.PAIRED, onStateChange)
                            } else if (json.contains("\"type\":\"ack\"")) {
                                updateState(PartnerLinkState.PAIRED, onStateChange)
                            }
                        }
                    }
                } catch (_: Throwable) {
                    // Socket closed
                }
            }

            // Periodic MQTT PINGREQ keepalive
            val pingJob = readerScope.launch {
                while (isActive) {
                    delay(25_000L)
                    try {
                        synchronized(out) {
                            writeMaskedBinaryFrame(out, byteArrayOf(0xC0.toByte(), 0x00))
                        }
                    } catch (_: Throwable) {
                        break
                    }
                }
            }

            try {
                for (json in sendQueue) {
                    synchronized(out) {
                        writeMaskedBinaryFrame(out, buildMqttPublishPacket(topic, json))
                    }
                }
            } finally {
                readerJob.cancel()
                pingJob.cancel()
            }
        }
    }

    private fun updateState(
        next: PartnerLinkState,
        onStateChange: (PartnerLinkState, String) -> Unit,
    ) {
        linkState = next
        onStateChange(next, pairingCode)
    }

    fun sendNoteOn(midi: Int, velocity: Float) {
        if (!isConnected) return
        sendQueue.trySend(
            """{"type":"noteOn","midi":$midi,"velocity":$velocity,"senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendNoteOff(midi: Int) {
        if (!isConnected) return
        sendQueue.trySend(
            """{"type":"noteOff","midi":$midi,"senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendAllNotesOff() {
        if (!isConnected) return
        sendQueue.trySend(
            """{"type":"allNotesOff","senderId":"$senderId","timestampMs":${System.currentTimeMillis()}}"""
        )
    }

    fun sendSustain(enabled: Boolean) {
        if (!isConnected) return
        sendQueue.trySend("""{"type":"sustain","enabled":$enabled,"senderId":"$senderId"}""")
    }

    fun disconnect() {
        sendAllNotesOff()
        linkState = PartnerLinkState.IDLE
        pairingCode = ""
        sessionJob?.cancel()
        sessionJob = null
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

    private fun writeMaskedBinaryFrame(out: OutputStream, data: ByteArray) {
        val mask = ByteArray(4).also { random.nextBytes(it) }
        out.write(0x82) // FIN + Binary frame opcode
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

    private fun readHttpLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) return if (buf.size() == 0) null else buf.toString("UTF-8")
            if (b == '\n'.code) break
            if (b != '\r'.code) buf.write(b)
        }
        return buf.toString("UTF-8")
    }

    private fun readExact(input: InputStream, len: Int): ByteArray? {
        val out = ByteArray(len)
        var offset = 0
        while (offset < len) {
            val n = input.read(out, offset, len - offset)
            if (n <= 0) return null
            offset += n
        }
        return out
    }

    private fun readWsFramePayload(input: InputStream): ByteArray? {
        val b0 = input.read()
        val b1 = input.read()
        if (b0 == -1 || b1 == -1) return null
        val masked = (b1 and 0x80) != 0
        var len = b1 and 0x7F
        if (len == 126) {
            val ext = readExact(input, 2) ?: return null
            len = ((ext[0].toInt() and 0xFF) shl 8) or (ext[1].toInt() and 0xFF)
        } else if (len == 127) {
            val ext = readExact(input, 8) ?: return null
            len = ((ext[6].toInt() and 0xFF) shl 8) or (ext[7].toInt() and 0xFF)
        }
        val mask = if (masked) readExact(input, 4) else null
        val payload = readExact(input, len) ?: return null
        if (mask != null) {
            for (i in payload.indices) {
                payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            }
        }
        return payload
    }

    private fun extractMqttPublishPayloads(buf: ByteArray): List<String> {
        val list = mutableListOf<String>()
        var offset = 0
        while (offset < buf.size) {
            val header = buf[offset++].toInt() and 0xFF
            val type = (header shr 4) and 0x0F
            var multiplier = 1
            var remLen = 0
            while (offset < buf.size) {
                val digit = buf[offset++].toInt() and 0xFF
                remLen += (digit and 0x7F) * multiplier
                multiplier *= 128
                if ((digit and 0x80) == 0) break
            }
            if (offset + remLen > buf.size) break
            val start = offset
            val end = offset + remLen
            offset = end
            if (type == 3 && remLen >= 2) {
                val qos = (header shr 1) and 0x03
                val topicLen = ((buf[start].toInt() and 0xFF) shl 8) or (buf[start + 1].toInt() and 0xFF)
                val payloadStart = start + 2 + topicLen + if (qos > 0) 2 else 0
                if (payloadStart <= end) {
                    list.add(String(buf, payloadStart, end - payloadStart, Charsets.UTF_8))
                }
            }
        }
        return list
    }
}
