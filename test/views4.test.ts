// Records real server payloads for the Phase 4 games (WRITE_VIEWS=1) so the
// Flutter models and screens are tested against what the server really sends.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, type RoomView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'] });
let url = '';
const sockets: Socket[] = [];
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'views');
const save = (name: string, v: unknown) => process.env.WRITE_VIEWS && writeFileSync(join(dir, `${name}.json`), JSON.stringify(v, null, 1) + '\n');
beforeAll(async () => {
  mkdirSync(dir, { recursive: true });
  url = `http://localhost:${await app.listen(0)}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await app.close();
});

async function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    view: null as RoomView | null,
    emit: (e: string, p: object = {}) => s.timeout(3000).emitWithAck(e, { v: PROTOCOL_VERSION, ...p }) as Promise<any>,
    act: (action: object) => c.emit('game:action', { action }),
    until: async (pred: (v: RoomView) => boolean) => {
      for (let i = 0; i < 150; i++) {
        if (c.view && pred(c.view)) return c.view;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('timed out');
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  return c;
}

async function room(names: string[], group: string, gameId: string, options: object = {}) {
  const all = [await client()];
  const created = await all[0].emit('room:create', { name: names[0], group, tier: 'clean' });
  for (const n of names.slice(1)) {
    const c = await client();
    await c.emit('room:join', { code: created.code, name: n });
    all.push(c);
  }
  await all[0].until((v) => v.players.length === names.length);
  await all[0].emit('game:start', { gameId, options });
  await Promise.all(all.map((c) => c.until((v) => v.mode === 'game')));
  return all;
}
const g = (c: { view: RoomView | null }) => c.view!.game as any;

describe('phase 4 views', () => {
  it('20 questions', async () => {
    const all = await room(['Ada', 'Bayo', 'Chi'], 'friends', 'twenty-questions');
    const ans = all.find((c) => g(c).isAnswerer)!;
    const askers = all.filter((c) => c !== ans);
    await ans.act({ type: 'suggest' });
    save('twentyq-pick-answerer', await ans.until((v) => (v.game as any).suggestion !== null));
    await ans.act({ type: 'pick', secret: 'Eiffel Tower', category: 'Place' });
    await askers[0].until((v) => (v.game as any).phase === 'ask');
    await askers[0].act({ type: 'ask', text: 'Is it tall?' });
    await ans.until((v) => (v.game as any).questions.length === 1);
    await ans.act({ type: 'answer', index: 0, answer: 'yes' });
    await askers[1].act({ type: 'ask', text: 'Is it in Paris?' });
    const asking = await askers[1].until((v) => (v.game as any).questions.length === 2);
    expect((asking.game as any).secret).toBeNull();
    save('twentyq-ask-asker', asking);
    save('twentyq-ask-answerer', await ans.until((v) => (v.game as any).questions.length === 2));
    await ans.act({ type: 'answer', index: 1, answer: 'correct' });
    save('twentyq-over', await askers[0].until((v) => (v.game as any).phase === 'over'));
  });

  it('trivia', async () => {
    const all = await room(['Ada', 'Bayo'], 'church', 'trivia', { seconds: 20 });
    save('trivia-question', all[1].view);
    for (const c of all) await c.act({ type: 'answer', choice: 0 });
    const r = await all[0].until((v) => (v.game as any).phase === 'reveal');
    expect((r.game as any).correct).not.toBeNull();
    save('trivia-reveal', r);
  });

  it('guess the colleague', async () => {
    const all = await room(['Ada', 'Bayo', 'Chi'], 'office', 'guess-the-colleague');
    save('guess-write', all[0].view);
    for (const [i, c] of all.entries()) await c.act({ type: 'submit', text: ['Paper round', 'Waiter', 'Lifeguard'][i] });
    const guess = await all[1].until((v) => (v.game as any).phase === 'guess');
    save('guess-guess', guess);
    const ids = all.map((c) => c.view!.me.id);
    for (const c of all) {
      const mine = (c.view!.game as any).answers.find((a: any) => a.mine).index;
      const guesses = Object.fromEntries((c.view!.game as any).answers.filter((a: any) => !a.mine).map((a: any, k: number) => [a.index, ids[(k + 1) % 3]]));
      expect(guesses[mine]).toBeUndefined();
      await c.act({ type: 'guess', guesses });
    }
    save('guess-reveal', await all[0].until((v) => (v.game as any).phase === 'reveal'));
  });

  it('hot takes', async () => {
    const all = await room(['Ada', 'Bayo', 'Chi'], 'campus', 'hot-takes');
    save('hottakes-vote', all[2].view);
    for (const [i, c] of all.entries()) await c.act({ type: 'vote', agree: i < 2, predict: true });
    save('hottakes-reveal', await all[0].until((v) => (v.game as any).phase === 'reveal'));
  });
});
