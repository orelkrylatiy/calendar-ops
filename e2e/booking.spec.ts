import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const tomorrow = '2030-01-16';

async function open(page: Page) {
  await page.clock.setFixedTime(new Date(2030, 0, 15, 8, 0));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Календарь дня' })).toBeVisible();
  await page.getByLabel('Дата бронирования').fill(tomorrow);
  await expect(page.getByText('На эту дату пока нет бронирований.')).toBeVisible();
}

async function newBooking(page: Page) {
  await page.getByRole('button', { name: 'Новая бронь' }).click();
  await expect(page.getByRole('heading', { name: 'Забронировать комнату' })).toBeVisible();
}

test('creates, persists, edits and deletes a booking', async ({ page }) => {
  await open(page);
  await newBooking(page);
  await page.getByLabel('Название').fill('Планирование');
  await page.getByLabel('Начало', { exact: true }).fill('10:00');
  await page.getByLabel('Окончание', { exact: true }).fill('11:00');
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByText('Бронирование создано.')).toBeVisible();
  await page.reload();
  await page.getByLabel('Дата бронирования').fill(tomorrow);
  await page.getByRole('button', { name: /Изменить бронь: Планирование/ }).click();
  await page.getByLabel('Название').fill('Ретроспектива');
  await page.getByRole('button', { name: 'Сохранить изменения' }).click();
  await page.getByRole('button', { name: /Изменить бронь: Ретроспектива/ }).click();
  await page.getByRole('button', { name: 'Удалить бронь' }).click();
  await page.getByRole('button', { name: 'Да, удалить' }).click();
  await expect(page.getByText('На эту дату пока нет бронирований.')).toBeVisible();
});

test('validation errors prevent invalid submission; past dates are read-only for create', async ({
  page,
}) => {
  await open(page);
  await newBooking(page);
  await page.getByLabel('Начало', { exact: true }).fill('10:00');
  await page.getByLabel('Окончание', { exact: true }).fill('10:29');
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByText('Минимальная длительность — 30 минут.')).toBeVisible();
  await page.getByRole('button', { name: 'Отмена' }).click();
  await page.getByLabel('Дата бронирования').fill('2030-01-14');
  await expect(page.getByText('Прошедшая дата: создание брони недоступно.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Новая бронь' })).toBeDisabled();
});

test('409 refreshes bookings and retains user input; user can recover', async ({ page }, info) => {
  await open(page);
  await newBooking(page);
  await page.getByLabel('Название').fill('Сохранить черновик');
  await page.getByLabel('Начало', { exact: true }).fill('10:00');
  await page.getByLabel('Окончание', { exact: true }).fill('11:00');
  await page.getByText('Режим проверки API', { exact: true }).click();
  await page.getByRole('button', { name: 'Конфликт 409' }).click();
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByRole('alert')).toContainText('этот интервал заняли');
  await expect(
    page.getByRole('button', { name: /Изменить бронь: Бронь другого пользователя/ }),
  ).toBeVisible();
  await expect(page.getByLabel('Название')).toHaveValue('Сохранить черновик');
  await expect(page.getByLabel('Начало', { exact: true })).toHaveValue('10:00');
  await expect(page.getByLabel('Окончание', { exact: true })).toHaveValue('11:00');
  await page.screenshot({ path: info.outputPath('booking-conflict.png'), fullPage: true });
  await page.getByLabel('Начало', { exact: true }).fill('10:30');
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByText('Бронирование создано.')).toBeVisible();
});

test('failed save preserves draft; failed GET can be retried', async ({ page }) => {
  await open(page);
  await newBooking(page);
  await page.getByLabel('Название').fill('Повторить');
  await page.getByText('Режим проверки API', { exact: true }).click();
  await page.getByRole('button', { name: 'Ошибка сохранения' }).click();
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить');
  await expect(page.getByLabel('Название')).toHaveValue('Повторить');
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByText('Бронирование создано.')).toBeVisible();
  await page.getByRole('button', { name: 'Ошибка загрузки' }).click();
  await expect(
    page.getByRole('heading', { name: 'Не удалось загрузить расписание' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Повторить запрос' }).click();
  await expect(page.getByRole('heading', { name: 'Календарь дня' })).toBeVisible();
});

test('small and desktop screens do not overflow; form and timeline render', async ({
  page,
}, info) => {
  await open(page);
  await newBooking(page);
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBeTruthy();
    await expect(page.getByRole('heading', { name: 'Забронировать комнату' })).toBeVisible();
  }
  await page.screenshot({ path: info.outputPath('booking-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: info.outputPath('booking-mobile.png'), fullPage: true });
});

test('today disables elapsed time and starts at the first available minute', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2030, 0, 15, 12, 15));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Календарь дня' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Слот 11:30 недоступен' })).toBeDisabled();
  await newBooking(page);
  await expect(page.getByLabel('Начало', { exact: true })).toHaveValue('12:15');
  await expect(page.getByLabel('Окончание', { exact: true })).toHaveValue('12:45');
  await page.getByLabel('Начало', { exact: true }).fill('12:00');
  await page.getByRole('button', { name: 'Создать бронь' }).click();
  await expect(page.getByText('Это время уже прошло.')).toBeVisible();
});
