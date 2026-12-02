import { useEffect, useId, useRef } from 'react';
import type { FormEvent } from 'react';
import type { BookingErrors, BookingInput } from '../domain/booking.ts';
import { minutes } from '../domain/booking.ts';

export type Draft = { id?: string; input: BookingInput };

type Props = {
  draft: Draft;
  errors: BookingErrors;
  message: string | null;
  busy: boolean;
  blocked: boolean;
  confirming: boolean;
  onChange: (input: BookingInput) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onConfirm: (value: boolean) => void;
  onDelete: () => void;
};

export function BookingForm(p: Props) {
  const { input, id } = p.draft;
  const uid = useId();
  const form = useRef<HTMLFormElement>(null);
  const duration = minutes(input.end) - minutes(input.start);

  useEffect(() => {
    form.current?.querySelector('input')?.focus();
  }, []);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    p.onSubmit();
  }

  const fieldError = (key: keyof BookingInput) =>
    p.errors[key] && (
      <small className="field-error" id={uid + key} role="alert">
        {p.errors[key]}
      </small>
    );

  return (
    <form className="card booking-form" ref={form} onSubmit={submit} noValidate aria-busy={p.busy}>
      <p className="eyebrow">{id ? 'РЕДАКТИРОВАНИЕ' : 'НОВАЯ БРОНЬ'}</p>
      <h2>{id ? 'Изменить бронь' : 'Забронировать комнату'}</h2>
      <p className="muted">Дата: {input.date.split('-').reverse().join('.')}</p>
      <fieldset disabled={p.busy}>
        <label className="field">
          <span>
            Название <small>необязательно</small>
          </span>
          <input
            value={input.title ?? ''}
            maxLength={120}
            placeholder="Например, встреча команды"
            onChange={(e) => p.onChange({ ...input, title: e.target.value })}
            aria-invalid={Boolean(p.errors.title)}
            aria-describedby={p.errors.title ? uid + 'title' : undefined}
          />
          {fieldError('title')}
        </label>
        <div className="time-fields">
          <label className="field">
            <span>Начало</span>
            <input
              type="time"
              min="09:00"
              max="17:30"
              step="60"
              required
              value={input.start}
              aria-invalid={Boolean(p.errors.start)}
              aria-describedby={p.errors.start ? uid + 'start' : undefined}
              onChange={(e) => p.onChange({ ...input, start: e.target.value })}
            />
            {fieldError('start')}
          </label>
          <label className="field">
            <span>Окончание</span>
            <input
              type="time"
              min="09:30"
              max="18:00"
              step="60"
              required
              value={input.end}
              aria-invalid={Boolean(p.errors.end)}
              aria-describedby={p.errors.end ? uid + 'end' : undefined}
              onChange={(e) => p.onChange({ ...input, end: e.target.value })}
            />
            {fieldError('end')}
          </label>
        </div>
        <p className="duration">
          {Number.isFinite(duration) && duration > 0
            ? 'Длительность: ' + duration + ' мин'
            : 'Укажите интервал'}{' '}
          <span>30–120 мин</span>
        </p>
      </fieldset>
      {(p.errors.date || p.errors.conflict || p.message) && (
        <div className="alert error" role="alert">
          {p.message && <p>{p.message}</p>}
          {p.errors.date && <p>{p.errors.date}</p>}
          {p.errors.conflict && <p>{p.errors.conflict}</p>}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy || p.blocked}>
          {p.busy ? 'Отправка…' : id ? 'Сохранить изменения' : 'Создать бронь'}
        </button>
        <button type="button" className="secondary" disabled={p.busy} onClick={p.onCancel}>
          Отмена
        </button>
      </div>
      {id &&
        (p.confirming ? (
          <div className="confirm" role="group" aria-label="Подтверждение удаления">
            <p>Удалить эту бронь? Действие нельзя отменить.</p>
            <button type="button" className="danger" disabled={p.busy} onClick={p.onDelete}>
              Да, удалить
            </button>
            <button
              type="button"
              className="secondary"
              disabled={p.busy}
              onClick={() => p.onConfirm(false)}
            >
              Не удалять
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="text-danger"
            disabled={p.busy}
            onClick={() => p.onConfirm(true)}
          >
            Удалить бронь
          </button>
        ))}
    </form>
  );
}
