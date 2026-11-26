// Builds the read-only MirrorView that watchers see from a host game's state.
// Rule: watchers see scores, timer, whose turn, and cards already played.
// The live card is hidden for games where the guessers must not see it.
import type { Card, GameInfo, GroupType } from './types';
import type { MirrorView } from './room/protocol';
import type { TimedTeamsState } from './timedTeams';
import type { DeckState } from './deck';
import { gameName } from './content';

const cardFace = (c: Card | undefined, label?: string): MirrorView['card'] =>
  c ? { text: c.text, ...(label ? { label } : {}), ...(c.options ? { options: c.options } : {}), ...(c.banned ? { banned: c.banned } : {}) } : null;

export function mirrorTimed(s: TimedTeamsState, game: GameInfo, group: GroupType, cards: Record<string, Card>, now: number): MirrorView {
  const team = s.teams[s.teamIndex];
  const hides = game.config?.mirrorHidesCard === true;
  const live = s.phase === 'playing' || s.phase === 'judging';
  const headline =
    s.phase === 'gameOver' ? 'Game over!'
    : s.phase === 'ready' ? `${team.name}'s turn · round ${s.round} of ${s.config.roundsPerTeam}`
    : s.phase === 'roundOver' ? `${team.name}'s round is over`
    : s.phase === 'judging' ? "Time's up! Did they get it?"
    : `${team.name} is playing`;
  return {
    gameId: game.id,
    title: gameName(game, group),
    headline,
    card: live && !hides ? cardFace(cards[s.currentCardId ?? '']) : null,
    cardHidden: live && hides,
    remainingMs: s.phase === 'playing' && s.roundEndsAt !== null ? Math.max(0, s.roundEndsAt - now) : null,
    scores: s.teams.map((t, i) => ({ name: t.name, score: t.score, active: i === s.teamIndex && s.phase !== 'gameOver' })),
    log: s.roundLog.map((e) => ({ text: cards[e.cardId]?.text ?? '', result: e.result })),
  };
}

export function mirrorDeck(
  s: DeckState, game: GameInfo, group: GroupType, cards: Record<string, Card>,
  extra: { headline?: string; kindLabel?: (kind: string) => string; remainingMs?: number | null } = {},
): MirrorView {
  const card = s.currentCardId ? cards[s.currentCardId] : undefined;
  const face = cardFace(card, s.currentKind && s.currentKind !== 'default' ? extra.kindLabel?.(s.currentKind) ?? s.currentKind : undefined);
  if (face && card?.answer && s.revealed) face.answer = card.answer;
  const player = s.players[s.turn];
  return {
    gameId: game.id,
    title: gameName(game, group),
    headline: extra.headline ?? (player ? `${player}'s turn` : `Card ${s.drawn}`),
    card: face,
    cardHidden: false,
    remainingMs: extra.remainingMs ?? null,
    scores: [],
    log: [],
  };
}
