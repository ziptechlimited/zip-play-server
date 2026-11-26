import { createServer } from 'node:http';
import cors from 'cors';
import express from 'express';
import { Server } from 'socket.io';
import { normalizeCode } from './shared/engine';
import type { Config } from './config';
import { RoomManager } from './rooms';
import { wireSockets } from './sockets';
import { memoryStore, type RoomStore } from './store';

export async function createApp(config: Config, store: RoomStore = memoryStore, now: () => number = Date.now) {
  const rooms = new RoomManager(config, now);
  for (const room of await store.load()) rooms.restore(room);

  const app = express();
  app.use(cors({ origin: config.corsOrigins }));
  app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.rooms.size }));
  // Lets the join screen say "no such room" before asking for a name.
  app.get('/rooms/:code', (req, res) => {
    const room = rooms.get(normalizeCode(req.params.code));
    if (!room) return res.status(404).json({ exists: false });
    res.json({ exists: true, group: room.group, players: room.players.length, mode: room.mode, gameId: room.gameId });
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: config.corsOrigins }, maxHttpBufferSize: 64_000 });
  const { broadcast } = wireSockets(io, rooms, store);

  const sweeper = setInterval(() => {
    const { changed, removed } = rooms.sweep();
    changed.forEach(broadcast);
    removed.forEach((r) => store.remove(r.code));
  }, 15_000);

  return {
    rooms,
    io,
    httpServer,
    listen: (port: number) => new Promise<number>((resolve) => httpServer.listen(port, () => resolve((httpServer.address() as { port: number }).port))),
    close: async () => {
      clearInterval(sweeper);
      io.close();
      await store.close();
    },
  };
}
