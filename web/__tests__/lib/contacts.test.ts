import { describe, expect, it } from 'vitest';
import { changeNotes, levelOf, noteList, personName, relationship, RELATIONSHIPS, sideOf } from '@/lib/contacts';
import { when } from '@/lib/client';

describe('contacts', () => {
  it('has exactly three relationships', () => {
    expect(RELATIONSHIPS.map((r) => r.label)).toEqual(['No contact', 'Engaged', 'Met virtually', 'Met in person', 'Close / champion']);
  });

  it('a human reply or logged outcome makes someone Friendly; your choice wins, including moving down', () => {
    expect(relationship({ replied: false, outcome: false })).toBe('none');
    expect(relationship({ replied: true, outcome: false })).toBe('friendly');
    expect(relationship({ replied: false, outcome: true })).toBe('friendly');
    expect(relationship({ replied: false, outcome: false }, 'champion')).toBe('champion');
    expect(relationship({ replied: true, outcome: true }, 'none')).toBe('none');
    expect(relationship({ replied: true, outcome: false }, 'best friend')).toBe('friendly');
  });

  it('groups by level and side like the audience rules', () => {
    expect([levelOf('CxO / Founder'), levelOf('VP'), levelOf('Director / Head of'), levelOf('Manager'), levelOf('IC'), levelOf(null)]).toEqual([0, 1, 2, 3, 4, 4]);
    expect(sideOf(false, 'Engineer')).toBe('Technical');
    expect(sideOf(false, 'Finance')).toBe('Business');
    expect(sideOf(false, 'Unknown')).toBe('Not sure');
  });
});

describe('stageOf', () => {
  const base = { sent: false, replied: false, outcomes: new Set<string>(), stopped: false };
  it('goes as far as what happened, and your pick wins', async () => {
    const { stageOf } = await import('@/lib/contacts');
    expect(stageOf(base)).toBe('new');
    expect(stageOf({ ...base, sent: true })).toBe('emailed');
    expect(stageOf({ ...base, sent: true, replied: true })).toBe('replied');
    expect(stageOf({ ...base, sent: true, outcomes: new Set(['meeting']) })).toBe('meeting');
    expect(stageOf({ ...base, outcomes: new Set(['meeting', 'opportunity']) })).toBe('opportunity');
    expect(stageOf({ ...base, sent: true, stopped: true })).toBe('stopped');
    expect(stageOf({ ...base, stopped: true, outcomes: new Set(['meeting']) })).toBe('meeting');
    expect(stageOf({ ...base, sent: true }, 'meeting')).toBe('meeting');
    expect(stageOf({ ...base, sent: true }, 'nonsense')).toBe('emailed');
  });
});

describe('notes', () => {
  it('reads an older single note as one entry, and lists newest first', () => {
    expect(noteList({ text: 'Met at lunch', by: 'import', at: 100 })).toEqual([{ id: 'n-100', text: 'Met at lunch', by: 'import', at: 100 }]);
    expect(noteList([{ id: 'aaaaaa', text: 'old', by: 'you', at: 1 }, { id: 'bbbbbb', text: 'new', by: 'you', at: 2 }]).map((n) => n.text)).toEqual(['new', 'old']);
    expect(noteList(null)).toEqual([]);
    expect(noteList([{ text: '  ' }, 'junk'])).toEqual([]);
  });

  it('adds dated notes, edits keep their date, and empty edits remove', () => {
    let list = changeNotes([], { id: 'note-1', text: ' First ' }, 10);
    list = changeNotes(list, { id: 'note-2', text: 'Second' }, 20);
    expect(list.map((n) => [n.text, n.at])).toEqual([['Second', 20], ['First', 10]]);
    list = changeNotes([{ id: 'n-5', text: 'imported', by: 'import', at: 5 }, ...list], { id: 'n-5', text: 'mine now' }, 30);
    expect(list.find((n) => n.id === 'n-5')).toEqual({ id: 'n-5', text: 'mine now', by: 'you', at: 5 });
    expect(changeNotes(list, { id: 'note-1', text: '' }, 40).map((n) => n.id)).toEqual(['n-5', 'note-2']);
    expect(changeNotes(list, { id: 'note-2', remove: true }, 40)).toHaveLength(2);
    expect(changeNotes(list, { id: 'new-one', text: '   ' }, 40)).toBe(list);
  });

  it('drops Salesforce placeholder names', () => {
    expect(personName('Alex', 'UNSPECIFIED')).toBe('Alex');
    expect(personName('UNSPECIFIED', 'unknown')).toBe('');
    expect(personName(' Sam ', 'Rivera')).toBe('Sam Rivera');
    expect(personName(null, undefined)).toBe('');
  });

  it('puts executive assistants with everyone else, but keeps assistant VPs', () => {
    expect(levelOf('CxO / Founder', 'Executive Assistant To The Chief Executive Officer')).toBe(4);
    expect(levelOf('CxO / Founder', 'Assistant to the CFO')).toBe(4);
    expect(levelOf('VP', 'Assistant Vice President, Data')).toBe(1);
    expect(levelOf('CxO / Founder', 'Chief Data Officer')).toBe(0);
  });

  it('shows the year only for dates outside this year', () => {
    const now = new Date();
    const thisYear = new Date(now.getFullYear(), 0, 15).getTime() / 1000;
    const lastYear = new Date(now.getFullYear() - 1, 11, 8).getTime() / 1000;
    expect(when(thisYear)).not.toMatch(String(now.getFullYear()));
    expect(when(lastYear)).toMatch(String(now.getFullYear() - 1));
  });
});
