// Normalises the hand-written deck files in content/decks/ into
// content/bundle.json (used by web, server and — via sync-mobile — Flutter).
// Fails loudly on anything malformed.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, TIERS } from '../src/shared/engine/content';
import type { Card, ContentBundle, Deck, GameInfo } from '../src/shared/engine/types';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'content');

type Raw = Record<string, unknown>;
interface RawDeck extends Raw {
  id: string; game: string; title: string; groups: string[];
  defaults?: Raw; cards?: (string | Raw)[]; sections?: { defaults?: Raw; cards: (string | Raw)[] }[];
}

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const errors: string[] = [];
const SECTION_KEYS = new Set(['defaults', 'cards']);
const CARD_KEYS = new Set(['text', 'tier', 'groups', 'kind', 'banned', 'options', 'answer']);
const fail = (msg: string) => errors.push(msg);
const validGroup = (g: string) => g === '*' || (GROUPS as string[]).includes(g);

export function buildBundle(): ContentBundle {
  const games = JSON.parse(readFileSync(join(root, 'games.json'), 'utf8')) as GameInfo[];
  const gameIds = new Set(games.map((g) => g.id));
  const decks: Deck[] = [];
  const cardIds = new Set<string>();

  for (const file of readdirSync(join(root, 'decks')).filter((f) => f.endsWith('.json')).sort()) {
    const raw = JSON.parse(readFileSync(join(root, 'decks', file), 'utf8')) as RawDeck[];
    for (const d of raw) {
      if (!gameIds.has(d.game)) fail(`${file}: deck ${d.id} references unknown game ${d.game}`);
      d.groups.forEach((g) => validGroup(g) || fail(`${d.id}: bad group ${g}`));
      const sections = d.sections ?? [{ cards: d.cards ?? [] }];
      const cards: Card[] = [];
      for (const section of sections) {
        for (const key of Object.keys(section)) if (!SECTION_KEYS.has(key)) fail(`${d.id}: unknown section key "${key}" (put it in defaults)`);
        for (const key of Object.keys({ ...d.defaults, ...section.defaults })) if (!CARD_KEYS.has(key)) fail(`${d.id}: unknown default "${key}"`);
        for (const entry of section.cards) {
          if (typeof entry !== 'string') for (const key of Object.keys(entry)) if (!CARD_KEYS.has(key)) fail(`${d.id}: unknown card key "${key}"`);
          const c = { ...d.defaults, ...section.defaults, ...(typeof entry === 'string' ? { text: entry } : entry) } as Raw;
          const options = c.options as string[] | undefined;
          const text = (c.text as string | undefined) || (options ? options.join(' / ') : '');
          const card: Card = {
            id: `${d.id}-${fnv1a(text)}`,
            tier: c.tier as Card['tier'],
            groups: c.groups as Card['groups'],
            text,
          };
          if (c.kind) card.kind = c.kind as string;
          if (c.banned) card.banned = c.banned as string[];
          if (options) card.options = options;
          if (c.answer) card.answer = c.answer as string;

          const where = `${d.id} "${text}"`;
          if (!text) fail(`${d.id}: card with no text`);
          if (!(TIERS as string[]).includes(card.tier)) fail(`${where}: bad tier ${card.tier}`);
          if (!Array.isArray(card.groups) || card.groups.length === 0) fail(`${where}: no groups`);
          else card.groups.forEach((g) => validGroup(g) || fail(`${where}: bad group ${g}`));
          if (cardIds.has(card.id)) fail(`${where}: duplicate card`);
          if (d.game === 'forbidden-words' && card.banned?.length !== 5) fail(`${where}: needs 5 banned words`);
          if (d.game === 'would-you-rather' && card.options?.length !== 2) fail(`${where}: needs 2 options`);
          if (d.game === 'finish-the-verse' && !card.answer) fail(`${where}: needs an answer`);
          if (d.game === 'truth-or-dare' && card.kind !== 'truth' && card.kind !== 'dare') fail(`${where}: kind must be truth/dare`);
          if (d.game === 'imposter' && !card.kind) fail(`${where}: imposter words need a category (kind)`);
          if (d.game === 'trivia' && (card.options?.length !== 4 || !card.answer || !card.options.includes(card.answer) || new Set(card.options).size !== 4)) {
            fail(`${where}: trivia needs 4 different options including the answer`);
          }
          cardIds.add(card.id);
          cards.push(card);
        }
      }
      decks.push({ id: d.id, game: d.game, title: d.title, groups: d.groups as Deck['groups'], cards });
    }
  }

  for (const g of games) {
    const needsDeck = g.engine === 'timedTeams' || g.engine === 'deck' || (g.engine === 'room' && g.config?.needsDeck === true);
    if (needsDeck && !decks.some((d) => d.game === g.id)) {
      fail(`game ${g.id} has no decks`);
    }
  }
  if (errors.length) throw new Error(`Content errors:\n  ${errors.join('\n  ')}`);
  return { version: 1, games, decks };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bundle = buildBundle();
  writeFileSync(join(root, 'bundle.json'), JSON.stringify(bundle, null, 1) + '\n');
  const cards = bundle.decks.reduce((n, d) => n + d.cards.length, 0);
  console.log(`bundle.json: ${bundle.games.length} games, ${bundle.decks.length} decks, ${cards} cards`);
}
