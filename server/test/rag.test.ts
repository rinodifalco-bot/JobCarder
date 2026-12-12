import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forward, ragFor } from '../src/jobs.js';

const now = new Date('2026-12-11T12:00:00Z');
const at = (min: number) => new Date(now.getTime() + min * 60000);

test('traffic light rules', () => {
  assert.equal(ragFor({ status: 'draft', due_at: null, sent_at: null }, now).rag, 'grey');
  assert.equal(ragFor({ status: 'sent', due_at: at(600), sent_at: at(-5) }, now).rag, 'amber');
  assert.equal(ragFor({ status: 'sent', due_at: at(600), sent_at: at(-16) }, now).rag, 'red');
  assert.equal(ragFor({ status: 'received', due_at: at(-1), sent_at: at(-60) }, now).rag, 'red');
  assert.equal(ragFor({ status: 'received', due_at: at(90), sent_at: at(-60) }, now).rag, 'amber');
  assert.equal(ragFor({ status: 'started', due_at: at(90), sent_at: at(-60) }, now).rag, 'green');
  assert.equal(ragFor({ status: 'done', due_at: at(-90), sent_at: at(-600) }, now).rag, 'amber');
  assert.equal(ragFor({ status: 'signed', due_at: at(-90), sent_at: at(-600) }, now).rag, 'green');
});

test('status only moves forward', () => {
  assert.equal(forward('done', 'started'), 'done');
  assert.equal(forward('received', 'opened'), 'opened');
  assert.equal(forward('cancelled', 'done'), 'cancelled');
});
