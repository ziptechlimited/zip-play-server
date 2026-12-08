// Runs one parity fixture through the TS engine. mobile/test/parity_test.dart
// does the same with the Dart port and must produce identical JSON.
import { nextU32 } from '../src/shared/engine/rng';
import { initTimedTeams, timedTeamsReducer, type TimedTeamsAction, type TimedTeamsInit } from '../src/shared/engine/timedTeams';
import { initDeck, deckReducer, type DeckAction, type DeckInit } from '../src/shared/engine/deck';
import { initScoreboard, scoreboardReducer, splitTeams, spin, type ScoreboardAction } from '../src/shared/engine/toolkit';
import { mirrorDeck, mirrorTimed } from '../src/shared/engine/mirror';
import type { Card, GameInfo } from '../src/shared/engine/types';
import { ROOM_GAMES } from '../src/shared/engine/room';
import { maskText } from '../src/shared/engine/moderation';
import { decksFor } from '../src/shared/engine/content';
import { roomPhaseSound } from '../src/shared/engine/sounds';
import { avatarPreset, defaultAvatar } from '../src/shared/engine/avatars';
import type { Deck, Session } from '../src/shared/engine/types';

export interface Fixture {
  name: string;
  engine: 'rng' | 'timedTeams' | 'deck' | 'scoreboard' | 'splitTeams' | 'spin' | 'mirrorTimed' | 'mirrorDeck' | 'room' | 'mask' | 'decksFor' | 'roomSound' | 'avatar' | 'roomBots';
  init: any;
  actions?: any[];
  expect?: unknown;
}

export function runFixture(f: Fixture): unknown {
  switch (f.engine) {
    case 'rng': {
      let state = f.init.seed as number;
      const values: number[] = [];
      for (let i = 0; i < f.init.count; i++) {
        const r = nextU32(state);
        values.push(r.value);
        state = r.state;
      }
      return { values, state };
    }
    case 'timedTeams':
      return (f.actions ?? []).reduce(
        (s, a: TimedTeamsAction) => timedTeamsReducer(s, a),
        initTimedTeams(f.init as TimedTeamsInit),
      );
    case 'deck':
      return (f.actions ?? []).reduce((s, a: DeckAction) => deckReducer(s, a), initDeck(f.init as DeckInit));
    case 'scoreboard':
      return (f.actions ?? []).reduce((s, a: ScoreboardAction) => scoreboardReducer(s, a), initScoreboard(f.init.names));
    case 'splitTeams':
      return splitTeams(f.init.names, f.init.teamCount, f.init.seed);
    case 'spin':
      return spin(f.init.count, f.init.seed);
    case 'mirrorTimed': {
      const state = (f.actions ?? []).reduce((s, a: TimedTeamsAction) => timedTeamsReducer(s, a), initTimedTeams(f.init.state));
      return mirrorTimed(state, f.init.game as GameInfo, f.init.group, f.init.cards as Record<string, Card>, f.init.now);
    }
    case 'room': {
      // init: { game, players, cards, seed, options }; actions: steps
      // { by, host?, action } or { sync: players[] }. Result: final state + every player's view.
      const def = ROOM_GAMES[f.init.game];
      let state = def.init({ players: f.init.players, cards: f.init.cards, seed: f.init.seed, options: f.init.options ?? {}, now: f.init.now ?? 0 });
      let roster: { id: string; name: string }[] = f.init.players;
      for (const step of f.actions ?? []) {
        if (step.sync) {
          roster = step.sync;
          state = def.syncPlayers(state, roster);
        } else state = def.reduce(state, step.action, step.by, step.host === true);
      }
      return { state, views: Object.fromEntries(roster.map((p) => [p.id, def.view(state, p.id)])) };
    }
    case 'roomBots': {
      // init: { game, players, cards, seed, options, scripted?, limit }. Scripted steps run first,
      // then computer players take every turn (up to `limit` moves). Checks the bots agree too.
      const def = ROOM_GAMES[f.init.game];
      let state = def.init({ players: f.init.players, cards: f.init.cards ?? [], seed: f.init.seed, options: f.init.options ?? {}, now: 0 });
      for (const step of f.actions ?? []) state = def.reduce(state, step.action, step.by, step.host === true);
      const moves: unknown[] = [];
      for (let i = 0; i < f.init.limit; i++) {
        const who = def.actors!(state);
        if (!who.length) break;
        const a = def.bot!(state, who[0]);
        if (!a) break;
        moves.push([who[0], a]);
        state = def.reduce(state, a, who[0], false);
      }
      return { state, moves, views: Object.fromEntries((f.init.players as { id: string }[]).map((p) => [p.id, def.view(state, p.id)])) };
    }
    case 'avatar':
      // Default preset per seed, and what each ref resolves to.
      return {
        defaults: (f.init.seeds as string[]).map((seed) => defaultAvatar(seed)),
        presets: (f.init.refs as unknown[]).map((r) => avatarPreset(r)),
      };
    case 'mask':
      return (f.init.texts as string[]).map((t) => maskText(t));
    case 'roomSound':
      return (f.init.cases as [string, { phase?: string } | null, Record<string, unknown> | null][]).map(([g, prev, next]) => roomPhaseSound(g, prev, next));
    case 'decksFor':
      return (f.init.sessions as Session[]).map((session) =>
        decksFor(f.init.decks as Deck[], f.init.gameId, session).map((d) => ({ id: d.id, cards: d.cards.map((c) => c.id) })));
    case 'mirrorDeck': {
      const state = (f.actions ?? []).reduce((s, a: DeckAction) => deckReducer(s, a), initDeck(f.init.state));
      return mirrorDeck(state, f.init.game as GameInfo, f.init.group, f.init.cards as Record<string, Card>, f.init.extra ?? {});
    }
  }
}
