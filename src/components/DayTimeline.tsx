import type { Booking } from '../domain/booking.ts';
import { CLOSE, OPEN, earliestStart, freeStart, minutes, timeString } from '../domain/booking.ts';

type Props = {
  date: string;
  bookings: Booking[];
  now: Date;
  disabled: boolean;
  onSlot: (minute: number) => void;
  onEdit: (booking: Booking) => void;
  selectedId?: string;
};

const rows = Array.from({ length: 18 }, (_, i) => OPEN + i * 30);
const percent = (minute: number) => ((minute - OPEN) / (CLOSE - OPEN)) * 100;

export function DayTimeline({ date, bookings, now, disabled, onSlot, onEdit, selectedId }: Props) {
  const cutoff = earliestStart(date, now);
  const bookedMinutes = bookings.reduce((sum, b) => sum + minutes(b.end) - minutes(b.start), 0);
  return (
    <section className="card schedule" aria-labelledby="schedule-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">РАСПИСАНИЕ</p>
          <h2 id="schedule-title">Календарь дня</h2>
        </div>
        <span className="tag">
          {bookings.length} · {bookedMinutes} мин занято
        </span>
      </div>
      <div className="legend" aria-label="Обозначения">
        <span>
          <i className="dot available" />
          Свободно
        </span>
        <span>
          <i className="dot occupied" />
          Занято
        </span>
        <span>
          <i className="dot elapsed" />
          Прошедшее
        </span>
      </div>
      {bookings.length === 0 && <p className="empty-note">На эту дату пока нет бронирований.</p>}
      <div className="timeline">
        <div className="axis" aria-hidden="true">
          {rows.map((minute) => (
            <span key={minute}>{timeString(minute)}</span>
          ))}
          <span className="axis-end">18:00</span>
        </div>
        <div className="grid" aria-label="Время с 09:00 до 18:00">
          {rows.map((minute) => {
            const start = freeStart(date, bookings, now, minute);
            const usable = start !== undefined && start < minute + 30;
            return (
              <button
                key={minute}
                className="slot"
                type="button"
                disabled={disabled || !usable}
                aria-label={
                  usable
                    ? 'Забронировать с ' + timeString(start)
                    : 'Слот ' + timeString(minute) + ' недоступен'
                }
                onClick={() => {
                  if (start !== undefined) onSlot(start);
                }}
              />
            );
          })}
          {cutoff > OPEN && (
            <div
              className="past-overlay"
              style={{ height: percent(cutoff) + '%' }}
              aria-hidden="true"
            />
          )}
          {bookings.map((b) => (
            <button
              type="button"
              key={b.id}
              className={'booking-block' + (b.id === selectedId ? ' selected' : '')}
              style={{
                top: percent(minutes(b.start)) + '%',
                height: percent(minutes(b.end)) - percent(minutes(b.start)) + '%',
              }}
              aria-label={
                'Изменить бронь: ' + (b.title || 'Без названия') + ', ' + b.start + '–' + b.end
              }
              onClick={() => onEdit(b)}
              disabled={disabled}
            >
              <strong>{b.title || 'Без названия'}</strong>
              <span>
                {b.start}–{b.end}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="booking-list" aria-label="Список бронирований">
        {bookings.map((b) => (
          <button
            type="button"
            className="list-item"
            key={b.id}
            onClick={() => onEdit(b)}
            disabled={disabled}
          >
            <span>
              <strong>{b.title || 'Без названия'}</strong>
              <small>
                {b.start}–{b.end}
              </small>
            </span>
            <span aria-hidden="true">→</span>
          </button>
        ))}
      </div>
    </section>
  );
}
