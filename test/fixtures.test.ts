import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runFixture, type Fixture } from '../fixtures/run';

const dir = join(__dirname, '..', 'fixtures', 'cases');
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

describe('parity fixtures (TS reference)', () => {
  it('has fixtures', () => expect(files.length).toBeGreaterThan(5));
  it.each(files)('%s', (file) => {
    const f = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Fixture;
    expect(JSON.parse(JSON.stringify(runFixture(f)))).toEqual(f.expect);
  });
});
