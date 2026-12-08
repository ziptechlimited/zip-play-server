import type { RoomGameDef } from './types';
import { imposter } from './imposter';
import { mostLikely } from './mostLikely';
import { twoTruths } from './twoTruths';
import { twentyQuestions } from './twentyQuestions';
import { trivia } from './trivia';
import { guessColleague } from './guessColleague';
import { hotTakes } from './hotTakes';
import { ludo } from './ludo';
import { chess } from './chess';
import { shapes, joker } from './shedding';
import { lineOfFive } from './lineOfFive';
import { funnyAnswers } from './funnyAnswers';
import { mafia } from './mafia';

export * from './types';
export * from './imposter';
export * from './mostLikely';
export * from './twoTruths';
export * from './twentyQuestions';
export * from './trivia';
export * from './guessColleague';
export * from './hotTakes';
export * from './ludo';
export * from './chess';
export * from './shedding';
export * from './lineOfFive';
export * from './funnyAnswers';
export * from './mafia';
export * from './protocol';

export const ROOM_GAMES: Record<string, RoomGameDef> = {
  [imposter.id]: imposter,
  [mostLikely.id]: mostLikely,
  [twoTruths.id]: twoTruths,
  [twentyQuestions.id]: twentyQuestions,
  [trivia.id]: trivia,
  [guessColleague.id]: guessColleague,
  [hotTakes.id]: hotTakes,
  [ludo.id]: ludo,
  [chess.id]: chess,
  [shapes.id]: shapes,
  [joker.id]: joker,
  [lineOfFive.id]: lineOfFive,
  [funnyAnswers.id]: funnyAnswers,
  [mafia.id]: mafia,
};

/** Games where computer players can take a seat and one phone can play several seats. */
export const TABLE_GAMES = [ludo.id, chess.id, shapes.id, joker.id, lineOfFive.id];
