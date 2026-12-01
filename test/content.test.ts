import { describe, expect, it } from 'vitest';
import { buildBundle } from '../scripts/build-content';
import bundleFile from '../content/bundle.json';
import { GROUPS, TIERS, allowedTiers, decksFor, effectiveTier, filterCards, gameAllowed } from '../src/shared/engine/content';
import type { ContentBundle, GroupType, Session, Tier } from '../src/shared/engine/types';

const bundle = buildBundle();
const allCards = bundle.decks.flatMap((d) => d.cards);

describe('content bundle', () => {
  it('committed bundle.json is up to date (run `npm run content`)', () => {
    expect(bundleFile as unknown as ContentBundle).toEqual(bundle);
  });
});

describe('group policy', () => {
  it('office and church only ever get Clean', () => {
    expect(allowedTiers('office', false)).toEqual(['clean']);
    expect(allowedTiers('church', false)).toEqual(['clean']);
  });

  it('friends and campus can opt into After Dark', () => {
    expect(allowedTiers('friends', false)).toEqual(TIERS);
    expect(allowedTiers('campus', false)).toEqual(TIERS);
  });

  it('public rooms are Clean whatever the group', () => {
    for (const group of GROUPS) {
      expect(allowedTiers(group, true)).toEqual(['clean']);
      expect(effectiveTier({ group, tier: 'afterDark', isPublic: true })).toBe('clean');
    }
  });

  it('a requested tier above the cap is lowered', () => {
    expect(effectiveTier({ group: 'office', tier: 'afterDark', isPublic: false })).toBe('clean');
    expect(effectiveTier({ group: 'friends', tier: 'regular', isPublic: false })).toBe('regular');
  });
});

describe('censoring', () => {
  const strictSessions: Session[] = [
    ...GROUPS.map((group) => ({ group, tier: 'afterDark' as const, isPublic: true })),
    { group: 'office', tier: 'afterDark', isPublic: false },
    { group: 'church', tier: 'afterDark', isPublic: false },
  ];

  it.each(strictSessions)('no Regular or After Dark card reaches $group (public: $isPublic)', (session) => {
    for (const card of filterCards(allCards, session)) expect(card.tier).toBe('clean');
    for (const game of bundle.games) {
      for (const deck of decksFor(bundle.decks, game.id, session)) {
        for (const card of deck.cards) expect(card.tier).toBe('clean');
      }
    }
  });

  it('cards tagged for other groups never leak in', () => {
    for (const group of GROUPS) {
      const session: Session = { group, tier: 'afterDark', isPublic: false };
      for (const card of filterCards(allCards, session)) {
        expect(card.groups.includes('*') || card.groups.includes(group)).toBe(true);
      }
    }
  });

  it('Clean filters out every Regular and After Dark card for friends', () => {
    const clean = filterCards(allCards, { group: 'friends', tier: 'clean', isPublic: false });
    expect(clean.every((c) => c.tier === 'clean')).toBe(true);
    expect(clean.length).toBeLessThan(filterCards(allCards, { group: 'friends', tier: 'afterDark', isPublic: false }).length);
  });
});

describe('every playable game has enough cards for every group it appears in', () => {
  const playable = bundle.games.filter((g) => g.phase === 1 && (g.engine === 'timedTeams' || g.engine === 'deck'));
  for (const game of playable) {
    for (const group of GROUPS) {
      const session: Session = { group, tier: 'clean', isPublic: false };
      if (!gameAllowed(game, session)) continue;
      it(`${game.id} / ${group}`, () => {
        const cards = decksFor(bundle.decks, game.id, session).flatMap((d) => d.cards);
        expect(cards.length).toBeGreaterThanOrEqual(10);
        if (game.id === 'truth-or-dare') {
          expect(cards.some((c) => c.kind === 'truth')).toBe(true);
          expect(cards.some((c) => c.kind === 'dare')).toBe(true);
        }
      });
    }
  }

  it('Finish the Verse is church-only', () => {
    const verse = bundle.games.find((g) => g.id === 'finish-the-verse')!;
    expect(GROUPS.filter((group) => gameAllowed(verse, { group, tier: 'clean', isPublic: false }))).toEqual(['church']);
  });
});

describe('After Dark focus on the real decks', () => {
  const s = (group: GroupType, tier: Tier, isPublic = false) => ({ group, tier, isPublic });
  const cards = (game: string, session: ReturnType<typeof s>) => decksFor(bundle.decks, game, session).flatMap((d) => d.cards);
  const spicyGames = ['truth-or-dare', 'never-have-i-ever', 'would-you-rather', 'hot-seat', 'most-likely-to', 'hot-takes'];

  it('After Dark sessions are mostly After Dark cards, with no Clean filler', () => {
    for (const game of spicyGames) {
      const c = cards(game, s('friends', 'afterDark'));
      expect(c.some((x) => x.tier === 'clean'), game).toBe(false);
      expect(c.filter((x) => x.tier === 'afterDark').length / c.length, game).toBeGreaterThan(0.45);
      expect(c.length, game).toBeGreaterThanOrEqual(40);
    }
  });

  it('Clean-only games still work in After Dark', () => {
    expect(cards('charades', s('friends', 'afterDark')).length).toBeGreaterThan(50);
    expect(cards('trivia', s('campus', 'afterDark')).length).toBeGreaterThan(50);
  });

  it('Office, Church and public rooms never see spicy cards, and have plenty to play', () => {
    for (const game of spicyGames.filter((g) => g !== 'hot-takes')) {
      for (const session of [s('office', 'afterDark'), s('church', 'afterDark'), s('friends', 'afterDark', true)]) {
        const c = cards(game, session);
        expect(c.every((x) => x.tier === 'clean'), `${game} ${session.group}`).toBe(true);
        expect(c.length, `${game} ${session.group}`).toBeGreaterThanOrEqual(40);
      }
    }
  });
});
