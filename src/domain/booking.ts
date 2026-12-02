export type Booking = {
  id: string;
  date: string;
  start: string;
  end: string;
  title?: string;
};

export type BookingInput = Omit<Booking, 'id'>;
export type BookingErrors = Partial<Record<keyof BookingInput | 'conflict', string>>;

export const OPEN = 9 * 60;
export const CLOSE = 18 * 60;
export const MIN_DURATION = 30;
export const MAX_DURATION = 120;

export function minutes(time: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function timeString(value: number): string {
  return (
    String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0')
  );
}

export function localDate(now = new Date()): string {
  return [
    String(now.getFullYear()).padStart(4, '0'),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

export function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T12:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function shiftDate(date: string, delta: number): string {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  return localDate(d);
}

export function earliestStart(date: string, now: Date): number {
  if (date < localDate(now)) return CLOSE;
  if (date > localDate(now)) return OPEN;
  const elapsed =
    now.getHours() * 60 + now.getMinutes() + (now.getSeconds() || now.getMilliseconds() ? 1 : 0);
  return Math.max(OPEN, Math.min(CLOSE, elapsed));
}

export function overlaps(a: BookingInput, b: BookingInput): boolean {
  return (
    a.date === b.date && minutes(a.start) < minutes(b.end) && minutes(a.end) > minutes(b.start)
  );
}

export function validateBooking(
  input: BookingInput,
  bookings: readonly Booking[],
  now: Date,
  editingId?: string,
): BookingErrors {
  const errors: BookingErrors = {};
  const start = minutes(input.start);
  const end = minutes(input.end);
  if (!validDate(input.date)) errors.date = 'Укажите корректную дату.';
  else if (input.date < localDate(now)) errors.date = 'Нельзя бронировать прошедшую дату.';
  if (!Number.isFinite(start) || start < OPEN || start >= CLOSE) {
    errors.start = 'Начало должно быть в пределах 09:00–18:00.';
  }
  if (!Number.isFinite(end) || end <= OPEN || end > CLOSE) {
    errors.end = 'Окончание должно быть в пределах 09:00–18:00.';
  }
  if (!errors.start && !errors.date && start < earliestStart(input.date, now)) {
    errors.start = 'Это время уже прошло.';
  }
  if (!errors.start && !errors.end) {
    if (start >= end) errors.end = 'Окончание должно быть позже начала.';
    else if (end - start < MIN_DURATION) errors.end = 'Минимальная длительность — 30 минут.';
    else if (end - start > MAX_DURATION) errors.end = 'Максимальная длительность — 2 часа.';
  }
  if (input.title !== undefined && input.title.length > 120) {
    errors.title = 'Не более 120 символов.';
  }
  if (
    !errors.date &&
    !errors.start &&
    !errors.end &&
    bookings.some((b) => b.id !== editingId && overlaps(input, b))
  ) {
    errors.conflict = 'Выбранное время пересекается с другой бронью.';
  }
  return errors;
}

export function freeStart(
  date: string,
  bookings: readonly Booking[],
  now: Date,
  preferred = OPEN,
): number | undefined {
  for (
    let start = Math.max(preferred, earliestStart(date, now));
    start + MIN_DURATION <= CLOSE;
    start++
  ) {
    const candidate = { date, start: timeString(start), end: timeString(start + MIN_DURATION) };
    if (!bookings.some((b) => overlaps(candidate, b))) return start;
  }
  return undefined;
}

export function sortBookings(bookings: readonly Booking[]): Booking[] {
  return [...bookings].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}
