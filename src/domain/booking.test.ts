import assert from 'node:assert/strict';
import test from 'node:test';
import {
  earliestStart,
  freeStart,
  localDate,
  minutes,
  overlaps,
  shiftDate,
  timeString,
  validDate,
  validateBooking,
} from './booking.ts';
import type { Booking, BookingInput } from './booking.ts';

const now = new Date(2030, 0, 15, 11, 12, 1);
const today = localDate(now);
const tomorrow = shiftDate(today, 1);
const yesterday = shiftDate(today, -1);
const candidate = (start = '10:00', end = '11:00', date = tomorrow): BookingInput => ({
  date,
  start,
  end,
});
const existing: Booking = { ...candidate(), id: 'existing' };
const validate = (start: string, end: string, date = tomorrow) =>
  validateBooking(candidate(start, end, date), [], now);

test('validates actual calendar dates and strict time strings', () => {
  assert.equal(validDate('2030-02-29'), false);
  assert.equal(validDate('2032-02-29'), true);
  assert.equal(validDate('2030-2-01'), false);
  assert.equal(validDate('2030-04-31'), false);
  assert.equal(minutes('09:30'), 570);
  assert.ok(Number.isNaN(minutes('9:30')));
  assert.ok(Number.isNaN(minutes('24:00')));
  assert.ok(Number.isNaN(minutes('09:60')));
  assert.equal(timeString(1080), '18:00');
});

test('enforces business day boundaries', () => {
  assert.deepEqual(validate('09:00', '09:30'), {});
  assert.deepEqual(validate('17:30', '18:00'), {});
  assert.ok(validate('08:59', '09:30').start);
  assert.ok(validate('17:30', '18:01').end);
  assert.ok(validate('18:00', '18:30').start);
});

test('rejects equal and reversed endpoints', () => {
  assert.ok(validate('10:00', '10:00').end);
  assert.ok(validate('11:00', '10:00').end);
  assert.ok(validate('', '11:00').start);
  assert.ok(validate('10:00', 'xx').end);
});

test('duration is inclusive from 30 to 120 minutes, with minute precision', () => {
  assert.ok(validate('10:00', '10:29').end);
  assert.deepEqual(validate('10:01', '10:31'), {});
  assert.deepEqual(validate('10:00', '12:00'), {});
  assert.ok(validate('10:00', '12:01').end);
});

test('overlap excludes touching endpoints and different dates', () => {
  assert.equal(overlaps(existing, candidate('11:00', '12:00')), false);
  assert.equal(overlaps(existing, candidate('09:00', '10:00')), false);
  assert.equal(overlaps(existing, candidate('10:30', '11:30')), true);
  assert.equal(overlaps(existing, candidate('09:30', '11:30')), true);
  assert.equal(overlaps(existing, candidate('10:10', '10:40')), true);
  assert.equal(overlaps(existing, candidate()), true);
  assert.equal(overlaps(existing, candidate('10:00', '11:00', today)), false);
});

test('edit ignores itself but not other bookings', () => {
  assert.ok(validateBooking(candidate(), [existing], now).conflict);
  assert.deepEqual(validateBooking(candidate(), [existing], now, existing.id), {});
  const other = { ...candidate('11:00', '12:00'), id: 'other' };
  assert.ok(
    validateBooking(candidate('10:30', '11:30'), [existing, other], now, existing.id).conflict,
  );
});

test('past dates and current minute with elapsed seconds are unavailable', () => {
  assert.ok(validate('12:00', '13:00', yesterday).date);
  assert.ok(validate('11:12', '12:00', today).start);
  assert.deepEqual(validate('11:13', '12:00', today), {});
  assert.equal(earliestStart(today, new Date(2030, 0, 15, 11, 12)), 672);
  assert.equal(earliestStart(today, now), 673);
  assert.equal(earliestStart(today, new Date(2030, 0, 15, 8, 0)), 540);
  assert.equal(earliestStart(today, new Date(2030, 0, 15, 19, 0)), 1080);
});

test('free start finds valid minute gaps, not just half-hour boundaries', () => {
  const b: Booking = { ...candidate('09:00', '09:37'), id: 'first' };
  assert.equal(freeStart(tomorrow, [b], now), 577);
  assert.equal(freeStart(tomorrow, [existing], now, 10 * 60), 660);
  assert.equal(freeStart(yesterday, [], now), undefined);
  assert.equal(freeStart(today, [], new Date(2030, 0, 15, 17, 31)), undefined);
});

test('title is optional and length is validated', () => {
  assert.deepEqual(validateBooking(candidate(), [], now), {});
  assert.ok(validateBooking({ ...candidate(), title: 'a'.repeat(121) }, [], now).title);
});
