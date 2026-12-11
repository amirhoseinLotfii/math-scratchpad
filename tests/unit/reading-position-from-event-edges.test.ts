import { describe, expect, it } from 'vitest';
import type { LearnEvent, LearnEventType } from '../../src/sync/events';
import {
  activityFromLearnEvent,
  isLocationLearnEvent,
  mergeLatestReadingPosition,
  positionTimestamp,
  readingPositionFromLearnEvent,
} from '../../src/features/progress/reading-position-from-event';
import type { ReadingPosition } from '../../src/features/progress/reading-position-types';

function event(type: LearnEventType, overrides: Partial<LearnEvent> = {}): LearnEvent {
  return {
    id: 'event-1', schema: 1, ts: '2026-12-01T10:00:00.000Z', deviceId: 'device-1',
    bankVersion: 'v21', session: 'session-1', chapter: 3, lesson: '3.1', section: '3.1-b', concept: 'relations',
    type,
    ...overrides,
  } as LearnEvent;
}

function position(overrides: Partial<ReadingPosition> = {}): ReadingPosition {
  return {
    userId: 'device-1', chapterId: '3', lessonId: '3.1', sectionId: '3.1-b',
    contentVersion: 'v21', lastActivity: 'reading', updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  };
}

describe('location event classification and activity mapping', () => {
  it('accepts location events and rejects snapshots', () => {
    expect(isLocationLearnEvent('lesson_open')).toBe(true);
    expect(isLocationLearnEvent('check_answer')).toBe(true);
    expect(isLocationLearnEvent('lesson_skip')).toBe(true);
    expect(isLocationLearnEvent('chapter_snapshot')).toBe(false);
  });

  it('maps event families onto reading activity types', () => {
    expect(activityFromLearnEvent('example_attempt')).toBe('example_viewed');
    expect(activityFromLearnEvent('example_revealed')).toBe('example_viewed');
    expect(activityFromLearnEvent('question_open')).toBe('exercise_started');
    expect(activityFromLearnEvent('practice_started')).toBe('exercise_started');
    expect(activityFromLearnEvent('tryit_attempt')).toBe('exercise_started');
    expect(activityFromLearnEvent('concept_complete')).toBe('exercise_completed');
    expect(activityFromLearnEvent('lesson_complete')).toBe('exercise_completed');
    expect(activityFromLearnEvent('step_added')).toBe('step_added');
    expect(activityFromLearnEvent('step_edited')).toBe('step_edited');
    expect(activityFromLearnEvent('answer_edited')).toBe('step_edited');
    expect(activityFromLearnEvent('check_answer')).toBe('answer_submitted');
    expect(activityFromLearnEvent('lesson_open')).toBe('reading');
  });
});

describe('readingPositionFromLearnEvent edge cases', () => {
  it('returns null for unknown lessons', () => {
    expect(readingPositionFromLearnEvent(event('lesson_open', { lesson: 'unknown' }))).toBeNull();
  });

  it('drops the chapter when the event has no chapter number and keeps unknown sections out', () => {
    const candidate = readingPositionFromLearnEvent(event('lesson_close', { chapter: 0, section: 'unknown' }));
    expect(candidate?.chapterId).toBeUndefined();
    expect(candidate?.sectionId).toBeUndefined();
    expect(candidate?.lessonId).toBe('3.1');
  });
});

describe('positionTimestamp edge cases', () => {
  it('tolerates null, ISO strings, and invalid values', () => {
    expect(positionTimestamp(null)).toBe(0);
    expect(positionTimestamp(undefined)).toBe(0);
    expect(positionTimestamp(position({ updatedAt: new Date('2026-12-02T00:00:00.000Z') }))).toBe(Date.parse('2026-12-02T00:00:00.000Z'));
    expect(positionTimestamp(position({ updatedAt: '2026-12-02T00:00:00.000Z' as unknown as Date }))).toBe(Date.parse('2026-12-02T00:00:00.000Z'));
    expect(positionTimestamp(position({ updatedAt: 'not-a-date' as unknown as Date }))).toBe(0);
  });
});

describe('mergeLatestReadingPosition edge cases', () => {
  it('returns the incoming position when there is no current one', () => {
    const incoming = position();
    expect(mergeLatestReadingPosition(null, incoming)).toBe(incoming);
  });

  it('keeps the current position object when the incoming one is older', () => {
    const current = position();
    const incoming = position({ updatedAt: new Date('2026-11-30T00:00:00.000Z'), lessonId: '1.1' });
    expect(mergeLatestReadingPosition(current, incoming)).toBe(current);
  });

  it('falls back to current userId and contentVersion when incoming fields are empty', () => {
    const current = position();
    const incoming = position({
      updatedAt: new Date('2026-12-02T00:00:00.000Z'),
      lessonId: '3.2',
      sectionId: undefined,
      userId: '',
      contentVersion: '',
      lastActivity: 'answer_submitted',
    });
    const merged = mergeLatestReadingPosition(current, incoming);
    expect(merged).toMatchObject({
      lessonId: '3.2',
      chapterId: '3',
      userId: 'device-1',
      contentVersion: 'v21',
      lastActivity: 'answer_submitted',
    });
  });

  it('treats equal timestamps as incoming-wins', () => {
    const current = position();
    const incoming = position({ lessonId: '9.9' });
    expect(mergeLatestReadingPosition(current, incoming).lessonId).toBe('9.9');
  });
});
