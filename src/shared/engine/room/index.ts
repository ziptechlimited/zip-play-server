import type { RoomGameDef } from './types';
import { imposter } from './imposter';
import { mostLikely } from './mostLikely';
import { twoTruths } from './twoTruths';

export * from './types';
export * from './imposter';
export * from './mostLikely';
export * from './twoTruths';
export * from './protocol';

export const ROOM_GAMES: Record<string, RoomGameDef> = {
  [imposter.id]: imposter,
  [mostLikely.id]: mostLikely,
  [twoTruths.id]: twoTruths,
};
