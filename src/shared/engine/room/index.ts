import type { RoomGameDef } from './types';
import { imposter } from './imposter';
import { mostLikely } from './mostLikely';
import { twoTruths } from './twoTruths';
import { twentyQuestions } from './twentyQuestions';
import { trivia } from './trivia';
import { guessColleague } from './guessColleague';
import { hotTakes } from './hotTakes';

export * from './types';
export * from './imposter';
export * from './mostLikely';
export * from './twoTruths';
export * from './twentyQuestions';
export * from './trivia';
export * from './guessColleague';
export * from './hotTakes';
export * from './protocol';

export const ROOM_GAMES: Record<string, RoomGameDef> = {
  [imposter.id]: imposter,
  [mostLikely.id]: mostLikely,
  [twoTruths.id]: twoTruths,
  [twentyQuestions.id]: twentyQuestions,
  [trivia.id]: trivia,
  [guessColleague.id]: guessColleague,
  [hotTakes.id]: hotTakes,
};
