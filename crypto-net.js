/* ==========================================================================
 * Ludo Online — Zero-Dependency E2E Encrypted MQTT-over-WSS Transport
 *
 * Works 100% statically on GitHub Pages with no backend server required.
 * - Uses native WebSocket speaking MQTT 3.1.1 over TLS (wss://)
 * - Automatic failover across public WSS brokers (EMQX -> HiveMQ)
 * - End-to-End AES-256-GCM encryption via Web Crypto API (PBKDF2 key derivation)
 * - Topic name is SHA-256 hashed so the room code is never exposed to brokers
 * ========================================================================== */

(function (global) {
  'use strict';

  const BROKERS = Object.freeze([
    { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
    { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' }
  ]);

  // Unambiguous Crockford-like alphabet (no 0/O/1/I/L)
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  function randomBytes(length) {
    const arr = new Uint8Array(length);
    global.crypto.getRandomValues(arr);
    return arr;
  }

  function randomHex(byteLen) {
    const bytes = randomBytes(byteLen);
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  }

  /**
   * Generate a clean high-entropy room code like "LD-7K4M-9P2X".
   */
  function generateRoomCode() {
    const rand = randomBytes(8);
    let part1 = '';
    let part2 = '';
    for (let i = 0; i < 4; i++) {
      part1 += CODE_ALPHABET[rand[i] % CODE_ALPHABET.length];
      part2 += CODE_ALPHABET[rand[i + 4] % CODE_ALPHABET.length];
    }
    return part1 + '-' + part2;
  }

  /**
   * Normalize and strictly validate a user-entered room code.
   */
  function normalizeRoomCode(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (cleaned.length < 4 || cleaned.length > 24) return '';
    return cleaned;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return global.btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = global.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  /**
   * Derive an opaque MQTT topic hash and AES-256-GCM CryptoKey from room code.
   */
  async function deriveRoomCrypto(roomCode) {
    const normalized = normalizeRoomCode(roomCode);
    if (!normalized) {
      throw new Error('Kode room tidak valid');
    }

    // 1. Opaque topic name (SHA-256 hash) so room code stays private
    const topicDigest = await global.crypto.subtle.digest(
      'SHA-256',
      textEncoder.encode('ludo-1v1-v1:topic:' + normalized)
    );
    const topicBytes = new Uint8Array(topicDigest).slice(0, 16);
    let topicHex = '';
    for (let i = 0; i < topicBytes.length; i++) {
      topicHex += topicBytes[i].toString(16).padStart(2, '0');
    }
    const topic = 'ludo-1v1-v1/' + topicHex;

    // 2. AES-256-GCM key via PBKDF2-SHA256
    const keyMaterial = await global.crypto.subtle.importKey(
      'raw',
      textEncoder.encode(normalized),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    const aesKey = await global.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: textEncoder.encode('ludo-1v1-e2ee-salt-v1'),
        iterations: 50000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    return { topic: topic, aesKey: aesKey };
  }

  async function encryptPayload(aesKey, obj) {
    const iv = randomBytes(12);
    const plaintext = textEncoder.encode(JSON.stringify(obj));
    const cipherBuf = await global.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      aesKey,
      plaintext
    );
    return JSON.stringify({
      v: 1,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(cipherBuf))
    });
  }

  async function decryptPayload(aesKey, rawText) {
    if (typeof rawText !== 'string' || rawText.length > 32768) {
      return null;
    }
    const envelope = JSON.parse(rawText);
    if (!envelope || envelope.v !== 1 || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
      return null;
    }
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.ct);
    if (iv.length !== 12 || ct.length < 16) return null;

    const plainBuf = await global.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv },
      aesKey,
      ct
    );
    return JSON.parse(textDecoder.decode(plainBuf));
  }

  /* ---- Minimal MQTT 3.1.1 Binary Codec ---- */

  function encodeRemainingLength(len) {
    const out = [];
    let x = len;
    do {
      let digit = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) digit |= 0x80;
      out.push(digit);
    } while (x > 0);
    return new Uint8Array(out);
  }

  function encodeUtf8Field(str) {
    const bytes = textEncoder.encode(str);
    const out = new Uint8Array(2 + bytes.length);
    out[0] = (bytes.length >> 8) & 0xff;
    out[1] = bytes.length & 0xff;
    out.set(bytes, 2);
    return out;
  }

  function concatBytes(arrays) {
    let total = 0;
    for (let i = 0; i < arrays.length; i++) total += arrays[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < arrays.length; i++) {
      out.set(arrays[i], offset);
      offset += arrays[i].length;
    }
    return out;
  }

  function buildConnectPacket(clientId) {
    const protoName = encodeUtf8Field('MQTT');
    const varHeader = concatBytes([
      protoName,
      new Uint8Array([
        0x04, // Protocol Level 4 (MQTT 3.1.1)
        0x02, // Connect Flags: Clean Session = 1
        0x00, 0x3c // Keep Alive = 60s
      ])
    ]);
    const payload = encodeUtf8Field(clientId);
    const remLen = encodeRemainingLength(varHeader.length + payload.length);
    return concatBytes([new Uint8Array([0x10]), remLen, varHeader, payload]);
  }

  function buildSubscribePacket(packetId, topic) {
    const varHeader = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
    const topicField = encodeUtf8Field(topic);
    const qos = new Uint8Array([0x00]); // QoS 0
    const remLen = encodeRemainingLength(varHeader.length + topicField.length + qos.length);
    return concatBytes([new Uint8Array([0x82]), remLen, varHeader, topicField, qos]);
  }

  function buildPublishPacket(topic, payloadText) {
    const topicField = encodeUtf8Field(topic);
    const payloadBytes = textEncoder.encode(payloadText);
    const remLen = encodeRemainingLength(topicField.length + payloadBytes.length);
    return concatBytes([new Uint8Array([0x30]), remLen, topicField, payloadBytes]);
  }

  function buildPingReqPacket() {
    return new Uint8Array([0xc0, 0x00]);
  }

  function buildDisconnectPacket() {
    return new Uint8Array([0xe0, 0x00]);
  }

  /**
   * EncryptedRoomClient manages a persistent, auto-reconnecting E2EE MQTT room.
   */
  function EncryptedRoomClient(options) {
    this.roomCode = normalizeRoomCode(options.roomCode);
    this.clientId = 'ludo_' + randomHex(8);
    this.onMessage = typeof options.onMessage === 'function' ? options.onMessage : function () {};
    this.onStatus = typeof options.onStatus === 'function' ? options.onStatus : function () {};

    this.ws = null;
    this.topic = '';
    this.aesKey = null;
    this.brokerIdx = 0;
    this.closed = false;
    this.connected = false;
    this.packetId = 1;
    this.rxBuffer = new Uint8Array(0);
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.connectTimeout = null;
    this.outbox = [];
  }

  EncryptedRoomClient.prototype.connect = async function () {
    this.closed = false;
    this.onStatus('connecting', 'Menyiapkan enkripsi room...');

    try {
      const derived = await deriveRoomCrypto(this.roomCode);
      this.topic = derived.topic;
      this.aesKey = derived.aesKey;
    } catch (_err) {
      this.onStatus('error', 'Kode room tidak valid.');
      return;
    }

    this._openSocket();
  };

  EncryptedRoomClient.prototype._openSocket = function () {
    if (this.closed) return;
    this._cleanupSocket();

    const broker = BROKERS[this.brokerIdx % BROKERS.length];
    this.onStatus('connecting', 'Menghubungkan ke server (' + broker.name + ')...');

    let ws;
    try {
      ws = new WebSocket(broker.url, 'mqtt');
    } catch (_err) {
      this._scheduleReconnect(true);
      return;
    }

    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const self = this;

    // Timeout if CONNACK does not arrive within 7 seconds
    this.connectTimeout = global.setTimeout(function () {
      if (!self.connected && self.ws === ws) {
        try { ws.close(); } catch (_e) {}
        self._scheduleReconnect(true);
      }
    }, 7000);

    ws.onopen = function () {
      if (self.closed || self.ws !== ws) return;
      ws.send(buildConnectPacket(self.clientId));
    };

    ws.onmessage = function (ev) {
      if (self.closed || self.ws !== ws) return;
      if (!(ev.data instanceof ArrayBuffer)) return;
      self._handleIncomingBytes(new Uint8Array(ev.data));
    };

    ws.onerror = function () {
      if (self.closed || self.ws !== ws) return;
      // onclose will trigger reconnect
    };

    ws.onclose = function () {
      if (self.closed || self.ws !== ws) return;
      const wasConnected = self.connected;
      self.connected = false;
      self._clearTimers();
      self._scheduleReconnect(!wasConnected);
    };
  };

  EncryptedRoomClient.prototype._handleIncomingBytes = function (chunk) {
    // Append chunk to rxBuffer
    const combined = new Uint8Array(this.rxBuffer.length + chunk.length);
    combined.set(this.rxBuffer, 0);
    combined.set(chunk, this.rxBuffer.length);
    this.rxBuffer = combined;

    // Parse all complete MQTT packets in rxBuffer
    while (this.rxBuffer.length >= 2) {
      const header = this.rxBuffer[0];
      const packetType = header >> 4;

      // Decode variable-length Remaining Length
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let malformed = false;
      let incomplete = false;

      while (true) {
        if (idx >= this.rxBuffer.length) {
          incomplete = true;
          break;
        }
        const byte = this.rxBuffer[idx++];
        remLen += (byte & 0x7f) * multiplier;
        if ((byte & 0x80) === 0) break;
        multiplier *= 128;
        if (multiplier > 128 * 128 * 128) {
          malformed = true;
          break;
        }
      }

      if (malformed) {
        this.rxBuffer = new Uint8Array(0);
        return;
      }
      if (incomplete) return;

      const totalLen = idx + remLen;
      if (this.rxBuffer.length < totalLen) return;

      const body = this.rxBuffer.slice(idx, totalLen);
      this.rxBuffer = this.rxBuffer.slice(totalLen);

      this._dispatchPacket(packetType, header, body);
    }
  };

  EncryptedRoomClient.prototype._dispatchPacket = function (packetType, header, body) {
    if (packetType === 2) {
      // CONNACK
      if (body.length >= 2 && body[1] === 0) {
        if (this.connectTimeout) {
          global.clearTimeout(this.connectTimeout);
          this.connectTimeout = null;
        }
        this.connected = true;
        this.packetId = (this.packetId % 65000) + 1;
        this.ws.send(buildSubscribePacket(this.packetId, this.topic));

        const self = this;
        this.pingTimer = global.setInterval(function () {
          if (self.ws && self.ws.readyState === WebSocket.OPEN) {
            self.ws.send(buildPingReqPacket());
          }
        }, 25000);

        this.onStatus('connected', 'Terhubung (Terenkripsi)');
        this._flushOutbox();
      } else {
        this._scheduleReconnect(true);
      }
      return;
    }

    if (packetType === 3) {
      // PUBLISH
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      let offset = 2 + topicLen;
      const qos = (header >> 1) & 0x03;
      if (qos > 0) offset += 2; // Packet Identifier for QoS 1/2
      if (offset > body.length) return;

      const payloadBytes = body.slice(offset);
      const rawText = textDecoder.decode(payloadBytes);
      const self = this;

      decryptPayload(this.aesKey, rawText)
        .then(function (msg) {
          if (!msg || typeof msg !== 'object') return;
          if (msg.senderId === self.clientId) return; // Ignore own echoed messages
          self.onMessage(msg);
        })
        .catch(function () {
          // Silently drop undecryptable / malformed packets
        });
    }
  };

  EncryptedRoomClient.prototype.send = async function (payload) {
    if (this.closed || !this.aesKey) return false;
    const envelope = Object.assign({}, payload, {
      senderId: this.clientId,
      ts: Date.now()
    });

    const encrypted = await encryptPayload(this.aesKey, envelope);
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buildPublishPacket(this.topic, encrypted));
      return true;
    }
    // Queue up to 10 pending messages while reconnecting
    if (this.outbox.length < 10) {
      this.outbox.push(encrypted);
    }
    return false;
  };

  EncryptedRoomClient.prototype._flushOutbox = function () {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.outbox.length > 0) {
      const msg = this.outbox.shift();
      this.ws.send(buildPublishPacket(this.topic, msg));
    }
  };

  EncryptedRoomClient.prototype._scheduleReconnect = function (switchBroker) {
    if (this.closed) return;
    this._cleanupSocket();
    if (switchBroker) {
      this.brokerIdx = (this.brokerIdx + 1) % BROKERS.length;
    }
    this.onStatus('reconnecting', 'Menyambung ulang...');
    const self = this;
    this.reconnectTimer = global.setTimeout(function () {
      self._openSocket();
    }, 2000);
  };

  EncryptedRoomClient.prototype._clearTimers = function () {
    if (this.pingTimer) {
      global.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimeout) {
      global.clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
    if (this.reconnectTimer) {
      global.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  };

  EncryptedRoomClient.prototype._cleanupSocket = function () {
    this._clearTimers();
    this.rxBuffer = new Uint8Array(0);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(buildDisconnectPacket());
        }
        ws.close();
      } catch (_e) {}
    }
  };

  EncryptedRoomClient.prototype.disconnect = function () {
    this.closed = true;
    this.connected = false;
    this.outbox = [];
    this._cleanupSocket();
    this.onStatus('disconnected', 'Terputus');
  };

  global.LudoNet = Object.freeze({
    generateRoomCode: generateRoomCode,
    normalizeRoomCode: normalizeRoomCode,
    EncryptedRoomClient: EncryptedRoomClient
  });
})(window);
