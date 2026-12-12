import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT ?? 8787);
// Everyone connects to everyone else, so each person uploads one stream per peer.
const maxPeers = Number(process.env.MAX_PEERS ?? 4);
const rooms = new Map();

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ maxPeers, rooms: [...rooms].map(([name, peers]) => ({ name, peers: [...peers].map((p) => p.name) })) }));
});

const wss = new WebSocketServer({ server });

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function leave(socket) {
  const room = socket.room && rooms.get(socket.room);
  socket.room = undefined;
  if (!room) return;
  room.delete(socket);
  for (const peer of room) send(peer, { type: 'peer-left', id: socket.id });
  if (!room.size) rooms.delete(socket.roomName);
  console.log(`${socket.name} left ${socket.roomName} (${room.size}/${maxPeers})`);
}

wss.on('connection', (socket) => {
  socket.id = randomUUID().slice(0, 8);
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
      if (room.size >= maxPeers) return send(socket, { type: 'full', max: maxPeers });
      socket.room = name;
      socket.roomName = name;
      socket.name = String(message.name ?? 'Guest').slice(0, 40);
      const others = [...room];
      room.add(socket);
      rooms.set(name, room);
      send(socket, { type: 'joined', room: name, id: socket.id, peers: others.map((p) => ({ id: p.id, name: p.name })) });
      for (const peer of others) send(peer, { type: 'peer-joined', id: socket.id, name: socket.name });
      console.log(`${socket.name} joined ${name} (${room.size}/${maxPeers})`);
      return;
    }
    if (message.type === 'leave') return leave(socket);
    const room = socket.room && rooms.get(socket.room);
    if (!room) return;
    const relayed = { ...message, from: socket.id };
    delete relayed.to;
    for (const peer of room) {
      if (peer !== socket && (!message.to || peer.id === message.to)) send(peer, relayed);
    }
  });
  socket.on('close', () => leave(socket));
});

server.listen(port, () => {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => `ws://${i.address}:${port}`);
  console.log(`signaling on ws://localhost:${port} (up to ${maxPeers} per room)`);
  for (const address of addresses) console.log(`           ${address}`);
});
