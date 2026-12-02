import { useCallback, useEffect, useRef, useState } from 'react';
import type { Booking } from '../domain/booking.ts';
import type { BookingApi } from '../api/bookings.ts';

type State = { date: string; data: Booking[]; loading: boolean; error: string | null };
const initial = (date: string): State => ({ date, data: [], loading: true, error: null });

export function useBookings(api: BookingApi, date: string) {
  const [state, setState] = useState<State>(() => initial(date));
  const pending = useRef<AbortController>();
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setState((old) => (old.date === date ? { ...old, loading: true, error: null } : initial(date)));
    try {
      const data = await api.list(date, controller.signal);
      if (!controller.signal.aborted) setState({ date, data, loading: false, error: null });
    } catch (e) {
      if (!controller.signal.aborted)
        setState((old) => ({
          date,
          data: old.date === date ? old.data : [],
          loading: false,
          error: e instanceof Error ? e.message : 'Не удалось загрузить бронирования.',
        }));
    }
  }, [api, date]);

  useEffect(() => {
    void refresh();
    return () => pending.current?.abort();
  }, [refresh]);

  return { ...(state.date === date ? state : initial(date)), refresh };
}
