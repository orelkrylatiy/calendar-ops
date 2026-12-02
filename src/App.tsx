import { useEffect, useState } from 'react';
import { ApiError } from './api/bookings.ts';
import type { BookingApi } from './api/bookings.ts';
import { DayTimeline } from './components/DayTimeline.tsx';
import { BookingForm } from './components/BookingForm.tsx';
import type { Draft } from './components/BookingForm.tsx';
import type { Booking, BookingErrors } from './domain/booking.ts';
import {
  freeStart,
  localDate,
  shiftDate,
  timeString,
  validDate,
  validateBooking,
} from './domain/booking.ts';
import { useBookings } from './hooks/useBookings.ts';
import type { DemoFault } from './mocks/server.ts';

export function App({ api, arm }: { api: BookingApi; arm?: (fault: DemoFault) => void }) {
  const [now, setNow] = useState(() => new Date());
  const [date, setDate] = useState(() => localDate());
  const { data, loading, error, refresh } = useBookings(api, date);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<BookingErrors>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [demo, setDemo] = useState('');
  const [armedFault, setArmedFault] = useState<DemoFault>();
  const today = localDate(now);
  const next = freeStart(date, data, now);
  const unavailable = loading || !!error;
  const displayDate = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(date + 'T12:00:00'));

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000 * 15);
    const update = () => setNow(new Date());
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
    };
  }, []);

  function clearForm() {
    setDraft(null);
    setErrors({});
    setFormMessage(null);
    setConfirming(false);
  }

  function changeDate(value: string) {
    if (busy || !validDate(value) || value === date) return;
    if (
      draft &&
      !window.confirm('Перейти на другую дату? Несохранённые данные формы будут сброшены.')
    )
      return;
    clearForm();
    setNotice('');
    setDate(value);
  }

  function openDraft(value: Draft) {
    if (busy || unavailable) return;
    if (draft && !window.confirm('Заменить текущую форму? Несохранённые данные будут сброшены.'))
      return;
    clearForm();
    setDraft(value);
    setNotice('');
  }

  function createAt(start: number) {
    const fresh = new Date();
    setNow(fresh);
    const actual = freeStart(date, data, fresh, start);
    if (actual === undefined) {
      setNotice('На выбранную дату нет подходящего свободного времени.');
      return;
    }
    openDraft({
      input: { date, start: timeString(actual), end: timeString(actual + 30), title: '' },
    });
  }

  function edit(b: Booking) {
    openDraft({
      id: b.id,
      input: { date: b.date, start: b.start, end: b.end, title: b.title ?? '' },
    });
  }

  async function submit() {
    if (!draft || busy || unavailable) return;
    const fresh = new Date();
    setNow(fresh);
    const found = validateBooking(draft.input, data, fresh, draft.id);
    setErrors(found);
    setFormMessage(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    setNotice('');
    try {
      if (draft.id) await api.update(draft.id, draft.input);
      else await api.create(draft.input);
      clearForm();
      setNotice(draft.id ? 'Изменения сохранены.' : 'Бронирование создано.');
      await refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Не удалось сохранить бронь.';
      setFormMessage(message);
      if (e instanceof ApiError) {
        setErrors(e.fields);
        if (e.status === 409 || e.status === 404) await refresh();
      }
    } finally {
      setBusy(false);
      setDemo('');
      setArmedFault(undefined);
    }
  }

  async function remove() {
    if (!draft?.id || busy) return;
    setBusy(true);
    setFormMessage(null);
    try {
      await api.remove(draft.id);
      clearForm();
      setNotice('Бронирование удалено.');
      await refresh();
    } catch (e) {
      setFormMessage(e instanceof Error ? e.message : 'Не удалось удалить бронь.');
      if (e instanceof ApiError && [404, 409].includes(e.status)) await refresh();
    } finally {
      setBusy(false);
      setDemo('');
      setArmedFault(undefined);
    }
  }

  function simulate(fault: DemoFault) {
    arm?.(fault);
    setArmedFault(fault === 'load' ? undefined : fault);
    if (fault === 'load') {
      setDemo('');
      void refresh();
    } else
      setDemo(
        fault === 'conflict'
          ? 'Следующее сохранение смоделирует конфликт.'
          : 'Следующая операция вернёт 503.',
      );
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ▦
          </span>
          <div>
            <strong>Calendar Ops</strong>
            <small>Рабочее пространство</small>
          </div>
        </div>
        <span className="header-pill">
          <i className="dot available" />
          Переговорная № 1
        </span>
      </header>
      <main className="shell">
        <div className="hero">
          <div>
            <p className="eyebrow">БРОНИРОВАНИЕ КОМНАТЫ</p>
            <h1>Переговорная</h1>
            <p className="muted">Выберите удобное время для вашей встречи.</p>
          </div>
          <button
            className="primary new-button"
            type="button"
            disabled={busy || unavailable || next === undefined}
            onClick={() => {
              if (next !== undefined) createAt(next);
            }}
          >
            ＋ Новая бронь
          </button>
        </div>
        <section className="date-bar card" aria-label="Выбор даты">
          <div>
            <p className="eyebrow">ВЫБРАННАЯ ДАТА</p>
            <h2 className="date-title">{displayDate}</h2>
          </div>
          <div className="date-controls">
            <button
              className="secondary arrow"
              type="button"
              aria-label="Предыдущий день"
              disabled={busy}
              onClick={() => changeDate(shiftDate(date, -1))}
            >
              ‹
            </button>
            <input
              type="date"
              aria-label="Дата бронирования"
              value={date}
              disabled={busy}
              onChange={(e) => changeDate(e.target.value)}
            />
            <button
              className="secondary arrow"
              type="button"
              aria-label="Следующий день"
              disabled={busy}
              onClick={() => changeDate(shiftDate(date, 1))}
            >
              ›
            </button>
            <button
              className="secondary"
              type="button"
              disabled={busy || date === today}
              onClick={() => changeDate(today)}
            >
              Сегодня
            </button>
          </div>
        </section>
        <div className="status-area" aria-live="polite">
          {notice && <p className="alert success">{notice}</p>}
          {date < today && <p className="alert info">Прошедшая дата: создание брони недоступно.</p>}
          {date >= today && !unavailable && next === undefined && (
            <p className="alert info">Нет доступных интервалов продолжительностью от 30 минут.</p>
          )}
        </div>
        <div className="layout">
          <div aria-busy={loading}>
            {loading && (
              <div className="card loading" role="status">
                <span className="spinner" />
                Загрузка бронирований…
              </div>
            )}
            {error && (
              <div className="card load-error" role="alert">
                <h2>Не удалось загрузить расписание</h2>
                <p>{error}</p>
                <button className="secondary" type="button" onClick={() => void refresh()}>
                  Повторить запрос
                </button>
              </div>
            )}
            {(!loading && !error) || data.length > 0 ? (
              <DayTimeline
                date={date}
                bookings={data}
                now={now}
                disabled={busy || unavailable}
                selectedId={draft?.id}
                onSlot={createAt}
                onEdit={edit}
              />
            ) : null}
          </div>
          <aside className="sidebar">
            {draft ? (
              <BookingForm
                key={draft.id ?? 'new'}
                draft={draft}
                errors={errors}
                message={formMessage}
                busy={busy}
                blocked={unavailable}
                confirming={confirming}
                onChange={(input) => {
                  setDraft({ ...draft, input });
                  setErrors({});
                  setFormMessage(null);
                }}
                onSubmit={() => void submit()}
                onCancel={clearForm}
                onConfirm={setConfirming}
                onDelete={() => void remove()}
              />
            ) : (
              <section className="card welcome">
                <span className="room-icon" aria-hidden="true">
                  ▦
                </span>
                <p className="eyebrow">ПЕРЕГОВОРНАЯ № 1</p>
                <h2>Запланируйте встречу</h2>
                <p className="muted">
                  Нажмите на свободный интервал или кнопку «Новая бронь». Чтобы изменить или удалить
                  встречу, выберите её в расписании.
                </p>
              </section>
            )}
            <section className="card rules">
              <p className="eyebrow">ПРАВИЛА</p>
              <h2>Условия бронирования</h2>
              <dl>
                <div>
                  <dt>Рабочие часы</dt>
                  <dd>09:00–18:00</dd>
                </div>
                <div>
                  <dt>Длительность</dt>
                  <dd>30–120 мин</dd>
                </div>
                <div>
                  <dt>Часовой пояс</dt>
                  <dd>Локальный</dd>
                </div>
              </dl>
              <p className="muted">
                Пересечения не допускаются. Соседние брони могут касаться границами.
              </p>
            </section>
            {arm && (
              <details className="card demo">
                <summary>Режим проверки API</summary>
                <p className="muted">
                  Одноразовые ошибки mock-сервера. Для проверки конфликта создайте новую бронь в
                  свободное время.
                </p>
                <div className="demo-buttons">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || loading}
                    onClick={() => simulate('load')}
                  >
                    Ошибка загрузки
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || armedFault === 'save'}
                    onClick={() => simulate('save')}
                  >
                    Ошибка сохранения
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || armedFault === 'conflict'}
                    onClick={() => simulate('conflict')}
                  >
                    Конфликт 409
                  </button>
                </div>
                <p aria-live="polite">{demo}</p>
              </details>
            )}
          </aside>
        </div>
        <footer>Calendar Ops · Демо бронирования · Данные хранятся в этом браузере</footer>
      </main>
    </div>
  );
}
