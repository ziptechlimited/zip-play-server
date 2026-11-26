// Optional persistence so rooms survive a restart/deploy. Without
// MONGODB_URI the server runs memory-only, which is fine for development.
import mongoose from 'mongoose';
import type { Room } from './rooms';

export interface RoomStore {
  load(): Promise<Room[]>;
  save(room: Room): void;
  remove(code: string): void;
  close(): Promise<void>;
}

export const memoryStore: RoomStore = {
  load: async () => [],
  save: () => {},
  remove: () => {},
  close: async () => {},
};

const RoomSnapshot = mongoose.model(
  'RoomSnapshot',
  new mongoose.Schema(
    {
      code: { type: String, required: true, unique: true },
      data: { type: mongoose.Schema.Types.Mixed, required: true },
      updatedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 },
    },
    { minimize: false },
  ),
);

/** Connect once; the room, stats and user stores share the connection. */
export async function connectMongo(uri: string) {
  if (mongoose.connection.readyState !== 1) await mongoose.connect(uri);
}

export async function mongoStore(uri: string): Promise<RoomStore> {
  await connectMongo(uri);
  const pending = new Map<string, { timer: NodeJS.Timeout; room: Room }>();
  let closing = false;
  const write = (room: Room) =>
    RoomSnapshot.updateOne({ code: room.code }, { data: room, updatedAt: new Date() }, { upsert: true }).catch((e) =>
      console.error('room save failed', room.code, e),
    );
  return {
    async load() {
      const docs = await RoomSnapshot.find().lean();
      return docs.map((d) => d.data as Room);
    },
    save(room) {
      if (closing) return; // shutting down: final state was already flushed
      // Debounce: rooms change many times a second during play.
      clearTimeout(pending.get(room.code)?.timer);
      const timer = setTimeout(() => {
        pending.delete(room.code);
        void write(room);
      }, 1000);
      pending.set(room.code, { timer, room });
    },
    remove(code) {
      clearTimeout(pending.get(code)?.timer);
      pending.delete(code);
      RoomSnapshot.deleteOne({ code }).catch(() => {});
    },
    async close() {
      // Write anything still waiting on the debounce before disconnecting.
      closing = true;
      const waiting = [...pending.values()];
      pending.clear();
      for (const p of waiting) clearTimeout(p.timer);
      await Promise.all(waiting.map((p) => write(p.room)));
      await mongoose.disconnect();
    },
  };
}
