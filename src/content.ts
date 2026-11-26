import bundleJson from '../content/bundle.json';
import { CURRENT_PHASE, ROOM_GAMES, decksFor, gameAllowed, type Card, type ContentBundle, type Session } from './shared/engine';

export const bundle = bundleJson as unknown as ContentBundle;

/** Room games this session may start right now. */
export function roomGameAllowed(gameId: string, session: Session): boolean {
  const info = bundle.games.find((g) => g.id === gameId);
  return !!info && info.engine === 'room' && info.phase <= CURRENT_PHASE && gameAllowed(info, session) && gameId in ROOM_GAMES;
}

/** Cards for a room game, already filtered for the room's group + tier. */
export function cardsFor(gameId: string, session: Session): Card[] {
  return decksFor(bundle.decks, gameId, session).flatMap((d) => d.cards);
}
