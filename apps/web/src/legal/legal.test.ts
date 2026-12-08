import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { blocks } from './blocks.ts';
import { OPERATOR, withOperator } from './operator.ts';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('the legal documents have every placeholder filled in, and the operator named', () => {
  for (const name of ['terms.md', 'privacy.md']) {
    const text = withOperator(read(name));
    assert.doesNotMatch(text, /\{\{/, `${name}: a placeholder isn't known`);
    assert.match(text, /^# /, `${name}: no title`);
  }
  // Placeholders until the operator's details are in: these documents can't go live without.
  for (const [key, value] of Object.entries(OPERATOR)) assert.doesNotMatch(value, /TO FILL IN/, `OPERATOR.${key}`);
  assert.match(OPERATOR.email, /^[^@\s]+@[^@\s]+\.[a-z]+$/);
});

test('the Markdown of the legal pages: headings, paragraphs and lists', () => {
  assert.deepEqual(blocks('# Title\n\nOne line\nand the next.\n\n## Part\n- a\n  continued\n- b\n\nAfter.'), [
    { kind: 'h1', text: 'Title' },
    { kind: 'p', text: 'One line and the next.' },
    { kind: 'h2', text: 'Part' },
    { kind: 'ul', items: ['a continued', 'b'] },
    { kind: 'p', text: 'After.' },
  ]);
});
