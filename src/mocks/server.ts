import type { Booking, BookingInput } from '../domain/booking.ts';
import {
  earliestStart,
  localDate,
  minutes,
  overlaps,
  sortBookings,
  timeString,
  validDate,
  validateBooking,
} from '../domain/booking.ts';

export type DemoFault = 'load' | 'save' | 'conflict';
export interface BookingStore {
  read(): Booking[];
  write(bookings: Booking[]): void;
}

export function memoryStore(initial: Booking[] = []): BookingStore {
  let records = [...initial];
  return {
    read: () => [...records],
    write: (next) => {
      records = [...next];
    },
  };
}

export function seed(now: Date): Booking[] {
  const date = localDate(now);
  return [
    { id: 'demo-1', date, start: '10:00', end: '11:00', title: 'Планирование команды' },
    { id: 'demo-2', date, start: '13:00', end: '14:00', title: 'Встреча с продуктом' },
    { id: 'demo-3', date, start: '15:30', end: '16:30', title: 'Дизайн-ревью' },
  ];
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const error = (status: number, message: string) => json({ message }, status);

function parseInput(value: unknown): BookingInput | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (
    typeof v.date !== 'string' ||
    typeof v.start !== 'string' ||
    typeof v.end !== 'string' ||
    (v.title !== undefined && typeof v.title !== 'string')
  )
    return;
  return {
    date: v.date,
    start: v.start,
    end: v.end,
    title: typeof v.title === 'string' ? v.title.trim() : undefined,
  };
}

export function createMockServer(
  store: BookingStore,
  options: { now?: () => Date; latency?: number; id?: () => string } = {},
) {
  const now = options.now ?? (() => new Date());
  const id = options.id ?? (() => crypto.randomUUID());
  let fault: DemoFault | undefined;

  async function handle(request: Request): Promise<Response> {
    if (options.latency) await new Promise((resolve) => setTimeout(resolve, options.latency));
    request.signal.throwIfAborted();
    const url = new URL(request.url);
    const match = /^\/api\/bookings(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return error(404, 'Маршрут не найден.');
    let recordId: string | undefined;
    try {
      recordId = match[1] ? decodeURIComponent(match[1]) : undefined;
    } catch {
      return error(400, 'Некорректный идентификатор.');
    }
    const method = request.method;
    if (method === 'GET' && !recordId) {
      if (fault === 'load') {
        fault = undefined;
        return error(503, 'Список временно недоступен.');
      }
      const date = url.searchParams.get('date') ?? '';
      if (!validDate(date)) return error(400, 'Некорректная дата.');
      return json(sortBookings(store.read().filter((b) => b.date === date)));
    }
    if (!((method === 'POST' && !recordId) || (recordId && ['PATCH', 'DELETE'].includes(method)))) {
      return error(405, 'Метод не поддерживается.');
    }
    const mutationFault = fault === 'save' || fault === 'conflict' ? fault : undefined;
    if (mutationFault) fault = undefined;
    if (mutationFault === 'save')
      return error(503, 'Не удалось сохранить изменения. Повторите попытку.');
    const raw = method === 'DELETE' ? null : await request.json().catch(() => null);
    request.signal.throwIfAborted();
    // Read, validate and write in one synchronous section after all awaits.
    const all = store.read();
    const existing = recordId ? all.find((b) => b.id === recordId) : undefined;
    if (recordId && !existing) return error(404, 'Бронирование уже удалено.');
    if (method === 'DELETE') {
      if (mutationFault === 'conflict')
        return error(409, 'Состояние изменилось на сервере. Проверьте обновлённый список.');
      store.write(all.filter((b) => b.id !== recordId));
      return new Response(null, { status: 204 });
    }
    const input = parseInput(
      method === 'PATCH' && raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { ...existing, ...raw }
        : raw,
    );
    if (!input) return error(400, 'Некорректные данные бронирования.');
    const clock = now();
    const fields = validateBooking(input, all, clock, recordId);
    if (Object.keys(fields).some((key) => key !== 'conflict')) {
      return json({ message: 'Проверьте данные бронирования.', fields }, 400);
    }
    if (fields.conflict)
      return json({ message: 'Это время уже занято. Выберите другой интервал.', fields }, 409);

    if (mutationFault === 'conflict') {
      // Model another user reserving a genuinely free 30-minute interval before this write.
      for (
        let start = Math.max(minutes(input.start), earliestStart(input.date, clock));
        start + 30 <= minutes(input.end);
        start++
      ) {
        const rival = {
          id: id(),
          date: input.date,
          start: timeString(start),
          end: timeString(start + 30),
          title: 'Бронь другого пользователя',
        };
        if (!all.some((b) => overlaps(rival, b))) {
          store.write([...all, rival]);
          return error(409, 'Пока вы заполняли форму, этот интервал заняли. Список обновлён.');
        }
      }
      return error(409, 'Состояние изменилось на сервере. Проверьте обновлённый список.');
    }
    const saved: Booking = { ...input, id: recordId ?? id() };
    store.write([...all.filter((b) => b.id !== saved.id), saved]);
    return json(saved, method === 'POST' ? 201 : 200);
  }

  return {
    handle,
    arm: (next: DemoFault) => {
      fault = next;
    },
  };
}
