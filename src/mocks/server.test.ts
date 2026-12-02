import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, createBookingApi } from '../api/bookings.ts';
import { createMockServer, memoryStore } from './server.ts';
import type { BookingInput } from '../domain/booking.ts';

const date = '2030-01-16';
const input: BookingInput = { date, start: '10:00', end: '11:00', title: 'Team' };
function setup() {
  let index = 0;
  const store = memoryStore();
  const server = createMockServer(store, {
    now: () => new Date(2030, 0, 15, 12),
    id: () => 'id-' + ++index,
  });
  return { store, server, api: createBookingApi(server.handle) };
}
const status = (n: number) => (e: unknown) => e instanceof ApiError && e.status === n;

test('GET, POST, PATCH and DELETE round trip; title optional', async () => {
  const { api } = setup();
  assert.deepEqual(await api.list(date), []);
  const saved = await api.create(input);
  assert.equal(saved.id, 'id-1');
  assert.deepEqual(await api.list(date), [saved]);
  assert.deepEqual(await api.list('2030-01-17'), []);
  const changed = await api.update(saved.id, { ...input, title: undefined, end: '11:30' });
  assert.equal(changed.end, '11:30');
  assert.equal(changed.title, input.title);
  await api.remove(saved.id);
  assert.deepEqual(await api.list(date), []);
  await assert.rejects(api.remove(saved.id), status(404));
});

test('actual response statuses and partial PATCH', async () => {
  const { server } = setup();
  const url = 'http://localhost/api/bookings';
  const post = await server.handle(
    new Request(url, { method: 'POST', body: JSON.stringify(input) }),
  );
  assert.equal(post.status, 201);
  const patch = await server.handle(
    new Request(url + '/id-1', { method: 'PATCH', body: JSON.stringify({ title: 'Updated' }) }),
  );
  assert.equal(patch.status, 200);
  assert.equal((await patch.json()).start, input.start);
  const del = await server.handle(new Request(url + '/id-1', { method: 'DELETE' }));
  assert.equal(del.status, 204);
});

test('server independently rejects invalid dates, bounds, duration, malformed JSON and past', async () => {
  const { api, server } = setup();
  for (const bad of [
    { ...input, date: '2030-02-30' },
    { ...input, start: '08:59' },
    { ...input, end: '10:29' },
    { ...input, end: '12:01' },
    { ...input, end: '09:30' },
    { ...input, date: '2030-01-14' },
    { ...input, date: '2030-01-15' },
  ])
    await assert.rejects(api.create(bad), status(400));
  const malformed = await server.handle(
    new Request('http://localhost/api/bookings', { method: 'POST', body: '{' }),
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await api.list(date), []);
});

test('adjacent bookings allowed; conflicting writes and edits rejected', async () => {
  const { api } = setup();
  const first = await api.create(input);
  await api.create({ ...input, start: '11:00', end: '12:00' });
  await assert.rejects(api.create({ ...input, start: '10:30', end: '11:30' }), status(409));
  await api.update(first.id, input);
  await assert.rejects(api.update(first.id, { ...input, end: '11:30' }), status(409));
  assert.equal((await api.list(date)).length, 2);
});

test('simultaneous writes in the same mock instance admit exactly one', async () => {
  const { api } = setup();
  const results = await Promise.allSettled([api.create(input), api.create(input)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.find((r) => r.status === 'rejected');
  assert.ok(rejected && rejected.status === 'rejected' && status(409)(rejected.reason));
});

test('server conflict simulation updates the schedule even when client believed it free', async () => {
  const { api, server } = setup();
  assert.deepEqual(await api.list(date), []);
  server.arm('conflict');
  await assert.rejects(api.create(input), status(409));
  const bookings = await api.list(date);
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0]?.title, 'Бронь другого пользователя');
  await api.create({ ...input, start: '10:30', end: '11:00' });
  assert.equal((await api.list(date)).length, 2);
});

test('temporary errors are one-shot and leave data untouched', async () => {
  const { api, server } = setup();
  server.arm('load');
  await assert.rejects(api.list(date), status(503));
  assert.deepEqual(await api.list(date), []);
  server.arm('save');
  await assert.rejects(api.create(input), status(503));
  assert.deepEqual(await api.list(date), []);
  const saved = await api.create(input);
  server.arm('save');
  await assert.rejects(api.remove(saved.id), status(503));
  assert.equal((await api.list(date)).length, 1);
});

test('aborted GET cannot deliver a stale response', async () => {
  const { api } = setup();
  const c = new AbortController();
  c.abort();
  await assert.rejects(api.list(date, c.signal), { name: 'AbortError' });
});

test('a simulated conflict is consumed even if the request has an ordinary conflict', async () => {
  const { api, server } = setup();
  await api.create(input);
  server.arm('conflict');
  await assert.rejects(api.create(input), status(409));
  await api.create({ ...input, start: '11:00', end: '11:30' });
  assert.equal((await api.list(date)).length, 2);
});
