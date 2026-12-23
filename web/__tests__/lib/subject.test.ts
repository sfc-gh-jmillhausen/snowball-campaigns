import { describe, expect, it } from 'vitest';
import { clampLimits } from '@/lib/limits';
import { checkMessage } from '@/lib/lint';
import { newSpec, validate } from '@/lib/spec';

// Same cases as the kit's tests/test_subjects.py: both must give the same answer.
const TEXT = 'Hi Alex!\nShort note.';
const HTML = '<p>Short note.</p>';
const CASES: [string, [string, string][]][] = [
  ['A way to reuse report calculations', []],
  ['Quick question about your pipelines', [['warn', "subject: generic ('Quick question'); say what's in it for them"]]],
  ['Re: Checking in', [['warn', "subject: generic ('Checking in'); say what's in it for them"]]],
  ['Re: Hello', [['warn', "subject: generic ('Hello'); say what's in it for them"]]],
  ['Materialized virtual columns are now generally available for every team',
    [['warn', 'subject is 71 characters; phones cut it off around 60']]],
];

describe('subject checks match the kit', () => {
  it.each(CASES)('%s', (subject, expected) => {
    expect(checkMessage(subject, TEXT, HTML)).toEqual(expected);
  });
});

describe('a first email cannot pose as a reply', () => {
  it.each(['Re: your data team', 'FWD: an idea', ' fw: notes'])('%s', (subject) => {
    const s = newSpec('Update', 'update', ['Avery Owner'], clampLimits({}));
    s.variants = { default: { subject, paragraphs: ['Short note.'] } };
    expect(validate(s, clampLimits({})).some((x) => x.includes('can’t start with Re: or Fwd:'))).toBe(true);
  });
});
