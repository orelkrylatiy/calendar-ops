import type { Booking } from '../domain/booking.ts';
import { createBookingApi } from '../api/bookings.ts';
import { createMockServer, memoryStore, seed } from './server.ts';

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
      if (Array.isArray(data)) return data as Booking[];
    } catch { /* Storage may be blocked; use session memory. */ }
    return fallback.read();
  },
  write(bookings: Booking[]) {
    fallback.write(bookings);
    try { localStorage.setItem(key, JSON.stringify(bookings)); } catch { /* Session memory remains usable. */ }
  },
};

export const mockServer = createMockServer(store, { latency: 350 });
export const bookingApi = createBookingApi(mockServer.handle);
