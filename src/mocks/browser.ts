import type { Booking } from '../domain/booking.ts';
import { CLOSE, OPEN, minutes, validDate } from '../domain/booking.ts';
import { createBookingApi } from '../api/bookings.ts';
import { createMockServer, memoryStore, seed } from './server.ts';

function isBooking(value: unknown): value is Booking {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Booking>;
  return (
    typeof item.id === 'string' &&
    typeof item.date === 'string' &&
    validDate(item.date) &&
    typeof item.start === 'string' &&
    typeof item.end === 'string' &&
    minutes(item.start) >= OPEN &&
    minutes(item.end) <= CLOSE &&
    minutes(item.end) - minutes(item.start) >= 30 &&
    minutes(item.end) - minutes(item.start) <= 120 &&
    (item.title === undefined || typeof item.title === 'string')
  );
}

const key = 'meeting-room-booking:v1';
const fallback = memoryStore(seed(new Date()));
const store = {
  read(): Booking[] {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) {
        const initial = fallback.read();
        localStorage.setItem(key, JSON.stringify(initial));
        return initial;
      }
      const data: unknown = JSON.parse(raw);
      if (Array.isArray(data) && data.every(isBooking)) {
        fallback.write(data);
        return data;
      }
    } catch {
      /* Storage may be blocked; use session memory. */
    }
    return fallback.read();
  },
  write(bookings: Booking[]) {
    fallback.write(bookings);
    try {
      localStorage.setItem(key, JSON.stringify(bookings));
    } catch {
      /* Session memory remains usable. */
    }
  },
};

export const mockServer = createMockServer(store, { latency: 350 });
export const bookingApi = createBookingApi(mockServer.handle);
