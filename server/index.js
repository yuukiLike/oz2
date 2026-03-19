const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3001;
const wss = new WebSocketServer({ port: PORT });

/**
 * rooms: Map<roomId, { clients: Set<WebSocket>, strokes: Array }>
 * Each stroke: { id, points, color, width }
 */
const rooms = new Map();

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, { clients: new Set(), strokes: [] });
  }
  return rooms.get(roomId);
}

function broadcast(room, message, exclude = null) {
  const data = JSON.stringify(message);
  for (const client of room.clients) {
    if (client !== exclude && client.readyState === 1 /* OPEN */) {
      client.send(data);
    }
  }
}

wss.on('connection', (ws, req) => {
  // Extract roomId from URL query string: ws://host:port?room=abc
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const roomId = url.searchParams.get('room') || 'default';
  const room = getOrCreateRoom(roomId);
  room.clients.add(ws);

  console.log(`[+] Client joined room "${roomId}" (${room.clients.size} total)`);

  // Send full stroke history to the new client
  ws.send(JSON.stringify({ type: 'init', strokes: room.strokes }));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'stroke-start':
        // A new stroke started; just relay to peers (state tracked per stroke-end)
        broadcast(room, msg, ws);
        break;

      case 'stroke-move':
        // Incremental points for an in-progress stroke
        broadcast(room, msg, ws);
        break;

      case 'stroke-end':
        // Stroke finished; save to history and relay
        if (msg.stroke) {
          room.strokes.push(msg.stroke);
        }
        broadcast(room, msg, ws);
        break;

      case 'clear':
        room.strokes = [];
        broadcast(room, msg, ws);
        break;

      default:
        break;
    }
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    console.log(`[-] Client left room "${roomId}" (${room.clients.size} remaining)`);
    if (room.clients.size === 0) {
      // Optional: keep room alive for a while; for MVP just leave it
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
  });
});

console.log(`Whiteboard WebSocket server running on ws://localhost:${PORT}`);
