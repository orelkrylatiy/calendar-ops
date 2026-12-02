import type { Booking, BookingErrors, BookingInput } from '../domain/booking.ts';

export type Transport = (request: Request) => Promise<Response>;

export class ApiError extends Error {
  readonly status: number;
  readonly fields: BookingErrors;

  constructor(status: number, message: string, fields: BookingErrors = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields;
  }
}

export function createBookingApi(transport: Transport = (request) => fetch(request)) {
  async function request<T>(
    path: string,
    method = 'GET',
    body?: BookingInput,
    signal?: AbortSignal,
  ): Promise<T> {
    const origin = globalThis.location?.origin ?? 'http://localhost';
    const response = await transport(
      new Request(new URL(path, origin), {
        method,
        signal,
        ...(body
          ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
          : {}),
      }),
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as {
        message?: string;
        fields?: BookingErrors;
      };
      throw new ApiError(
        response.status,
        error.message ?? 'Ошибка запроса. Попробуйте ещё раз.',
        error.fields,
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    list: (date: string, signal?: AbortSignal) =>
      request<Booking[]>(
        '/api/bookings?date=' + encodeURIComponent(date),
        'GET',
        undefined,
        signal,
      ),
    create: (input: BookingInput) => request<Booking>('/api/bookings', 'POST', input),
    update: (id: string, input: BookingInput) =>
      request<Booking>('/api/bookings/' + encodeURIComponent(id), 'PATCH', input),
    remove: (id: string) => request<void>('/api/bookings/' + encodeURIComponent(id), 'DELETE'),
  };
}

export type BookingApi = ReturnType<typeof createBookingApi>;
