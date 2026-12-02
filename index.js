const WebSocket = require('ws');
const crypto = require('crypto');

const port = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port });

// Eaglercraft Shared World Relay Protocol (v1)
const rooms = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

wss.on('connection', (ws) => {
  let state = 'HANDSHAKE';
  let roomCode = null;
  let isHost = false;
  let clientId = crypto.randomBytes(8).toString('hex');

  ws.on('message', (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length === 0) return;

    const packetId = buf[0];

    // 0x00: Client Handshake / Version Check
    if (state === 'HANDSHAKE' && packetId === 0x00) {
      // Send Server Handshake + Public STUN Servers (0x01)
      const stunList = JSON.stringify([
        "stun:://google.com",
        "stun:://google.com"
      ]);
      const stunBuf = Buffer.from(stunList, 'utf8');
      const header = Buffer.alloc(3);
      header[0] = 0x01; // Server Handshake OK
      header.writeUInt16BE(stunBuf.length, 1);
      ws.send(Buffer.concat([header, stunBuf]));
      state = 'READY';
      return;
    }

    // 0x02: Host Create World Room
    if (state === 'READY' && packetId === 0x02) {
      let code = generateCode();
      while (rooms.has(code)) code = generateCode();
      roomCode = code;
      isHost = true;
      rooms.set(code, { host: ws, clients: new Map() });

      const codeBuf = Buffer.from(code, 'utf8');
      const res = Buffer.alloc(2 + codeBuf.length);
      res[0] = 0x03; // Room Created
      res[1] = codeBuf.length;
      codeBuf.copy(res, 2);
      ws.send(res);
      state = 'IN_ROOM';
      return;
    }

    // 0x04: Client Join Room by Code
    if (state === 'READY' && packetId === 0x04) {
      const len = buf[1];
      const code = buf.slice(2, 2 + len).toString('utf8').toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(Buffer.from([0xFF, 0x01])); // Room not found
        return;
      }
      roomCode = code;
      isHost = false;
      room.clients.set(clientId, ws);
      state = 'IN_ROOM';

      // Notify Host of new client
      const idBuf = Buffer.from(clientId, 'utf8');
      const notify = Buffer.alloc(2 + idBuf.length);
      notify[0] = 0x05;
      notify[1] = idBuf.length;
      idBuf.copy(notify, 2);
      room.host.send(notify);
      return;
    }

    // 0x06 / 0x07: WebRTC ICE / SDP Signaling Relay
    if (state === 'IN_ROOM' && roomCode && rooms.has(roomCode)) {
      const room = rooms.get(roomCode);
      if (isHost) {
        const idLen = buf[1];
        const targetId = buf.slice(2, 2 + idLen).toString('utf8');
        const targetWs = room.clients.get(targetId);
        if (targetWs && targetWs.readyState === WebSocket.OPEN) {
          targetWs.send(buf);
        }
      } else if (room.host && room.host.readyState === WebSocket.OPEN) {
        const idBuf = Buffer.from(clientId, 'utf8');
        const forward = Buffer.alloc(2 + idBuf.length + buf.length - 1);
        forward[0] = packetId;
        forward[1] = idBuf.length;
        idBuf.copy(forward, 2);
        buf.copy(forward, 2 + idBuf.length, 1);
        room.host.send(forward);
      }
    }
  });

  ws.on('close', () => {
    if (roomCode && rooms.has(roomCode)) {
      const room = rooms.get(roomCode);
      if (isHost) {
        room.clients.forEach((c) => c.close());
        rooms.delete(roomCode);
      } else {
        room.clients.delete(clientId);
      }
    }
  });
});

console.log(`Eaglercraft Relay Server v1 running on port ${port}`);
