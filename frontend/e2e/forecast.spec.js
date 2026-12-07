// End-to-end: attendance forecasting (Stage 13; TC-06, AN-01, AN-04, AN-05, D1, U4, U5, U8).
// The real Python service forecasts from the organiser's synthetic history (70% show-up rate,
// so about 7 of 10). Gate staff check 2 tickets in through the API, the organiser completes
// the event, and the analytics page compares the frozen forecast with what happened.
// axe-core runs in both themes. TEST database only; all data is synthetic.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function expectAccessible(page, label) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
    );
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      `${label} (${theme} theme)`,
    ).toEqual([]);
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
}

async function checkIn(browser, baseURL, eventId, { email, password }, tokens) {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
  try {
    const api = context.request;
    const { csrfToken } = await (await api.get('/api/auth/session')).json();
    const login = await api.post('/api/auth/login', {
      headers: { 'X-CSRF-Token': csrfToken },
      data: { email, password },
    });
    expect(login.ok()).toBe(true);
    const csrf = (await login.json()).csrfToken;
    for (const token of tokens) {
      const scan = await api.post(`/api/gate/events/${eventId}/scans`, {
        headers: { 'X-CSRF-Token': csrf },
        data: { token, entranceLabel: 'Main gate' },
      });
      expect((await scan.json()).scan.result).toBe('accepted');
    }
  } finally {
    await context.close();
  }
}

test('organiser sees a labelled estimate, then forecast versus actual', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const event = JSON.parse(process.env.E2E_FORECAST_EVENTS)[testInfo.project.name];

  await page.goto('/login');
  await page.getByLabel('Email').fill(process.env.E2E_ORGANISER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_ORGANISER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/organiser\/events$/);

  // Opening a Published event's analytics generates the forecast (U4).
  await page.goto(`/organiser/events/${event.id}/analytics`);
  const forecast = page.getByRole('region', { name: 'Expected attendance' });
  await expect(forecast.getByText('About 7', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(forecast.getByText('Estimate', { exact: true })).toBeVisible();
  await expect(
    forecast.getByText(/Historical average, trained on your 3 completed synthetic test events/),
  ).toBeVisible();
  // Synthetic test event: never a range (ranges come only from real event history).
  await expect(
    forecast.getByText(/Ranges are only calculated from real event history/),
  ).toBeVisible();
  await expect(forecast.getByText(/This is an estimate, not a guarantee\./)).toBeVisible();
  await expectAccessible(page, 'Event analytics with forecast');

  // Check-in starts: the forecast freezes. Then the event is completed (U5, AN-04).
  await checkIn(browser, baseURL, event.id, event.staff, event.tokens);
  await page.goto(`/organiser/events/${event.id}`);
  for (const action of ['Start now', 'Confirm completion']) {
    await page.getByRole('button', { name: action }).click();
    await page.getByRole('dialog').getByRole('button', { name: action }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }

  await page.goto(`/organiser/events/${event.id}/analytics`);
  const comparison = page.getByRole('region', { name: 'Expected attendance' });
  await expect(comparison.getByRole('heading', { name: 'Forecast vs actual' })).toBeVisible();
  await expect(comparison.getByText('Actually checked in').locator('+ dd')).toHaveText('2');
  await expect(comparison.getByText('Difference (forecast − actual)').locator('+ dd')).toHaveText(
    '+5',
  );
  await expect(comparison.getByText(/frozen/)).toBeVisible();
  await expectAccessible(page, 'Forecast versus actual');

  // The overview's accuracy figures count only synthetic events here, labelled as such.
  await page.goto('/organiser/analytics');
  const accuracy = page.getByRole('region', { name: 'Forecast accuracy' });
  await expect(
    accuracy.getByText(/Synthetic test events \(simulated, not real-world results\)/),
  ).toBeVisible();
  await expect(
    accuracy.getByRole('rowheader', { name: 'From your synthetic test history' }),
  ).toBeVisible();
  await expectAccessible(page, 'Analytics overview with accuracy');
});
