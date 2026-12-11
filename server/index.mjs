import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT ?? 8787);
const rooms = new Map();

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ rooms: [...rooms].map(([name, peers]) => ({ name, peers: peers.size })) }));
});

const wss = new WebSocketServer({ server });

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function leave(socket) {
  const room = socket.room && rooms.get(socket.room);
  if (!room) return;
  room.delete(socket);
  for (const peer of room) send(peer, { type: 'peer-left', name: socket.name });
  if (!room.size) rooms.delete(socket.room);
  socket.room = undefined;
}

wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message.type === 'join') {
      leave(socket);
      const name = String(message.room ?? '').trim().toLowerCase();
      if (!name) return send(socket, { type: 'error', message: 'room is required' });
      const room = rooms.get(name) ?? new Set();
      if (room.size >= 2) return send(socket, { type: 'full' });
      socket.room = name;
      socket.name = String(message.name ?? 'Guest').slice(0, 40);
      room.add(socket);
      rooms.set(name, room);
      const others = [...room].filter((peer) => peer !== socket);
      send(socket, { type: 'joined', room: name, peers: others.map((peer) => peer.name) });
      for (const peer of others) send(peer, { type: 'peer-joined', name: socket.name });
      console.log(`${socket.name} joined ${name} (${room.size}/2)`);
      return;
    }
    if (message.type === 'leave') return leave(socket);
    const room = socket.room && rooms.get(socket.room);
    if (!room) return;
    for (const peer of room) if (peer !== socket) send(peer, message);
  });
  socket.on('close', () => leave(socket));
});

server.listen(port, () => {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => `ws://${i.address}:${port}`);
  console.log(`signaling on ws://localhost:${port}`);
  for (const address of addresses) console.log(`           ${address}`);
});
