// End-to-end: cancelling an event (Stage 14 phase 3; OPEN-10 decision 3). The organiser sees
// what the cancellation affects before confirming; afterwards the manual refund list appears
// (no automatic refunds); the attendee's ticket shows the cancellation instead of a QR code.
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

async function signIn(page, email, password) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('organiser cancels with a summary first; the attendee sees the cancellation', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const fixture = JSON.parse(process.env.E2E_CANCELLATION)[testInfo.project.name];

  await signIn(page, process.env.E2E_ORGANISER_EMAIL, process.env.E2E_ORGANISER_PASSWORD);
  await expect(page).toHaveURL(/\/organiser\/events$/);
  await page.goto(`/organiser/events/${fixture.eventId}`);
  await page.getByRole('button', { name: 'Cancel event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel this event?' });
  await expect(dialog.getByText('What this affects')).toBeVisible();
  await expect(dialog.getByText('Free', { exact: true }).locator('+ dd')).toHaveText('1');
  await expectAccessible(page, 'Cancel confirmation with summary');
  await dialog.getByRole('button', { name: 'Cancel event' }).click();
  await expect(page.getByText('Event cancelled.')).toBeVisible();

  // The manual refund list appears (nothing paid here) — and nothing is refunded by EventOS.
  await expect(page.getByRole('heading', { name: 'Paid tickets to refund' })).toBeVisible();
  await expect(page.getByText('No paid tickets to refund.')).toBeVisible();
  await expectAccessible(page, 'Cancelled event page');

  const context = await browser.newContext();
  try {
    const attendee = await context.newPage();
    await signIn(attendee, fixture.email, fixture.password);
    await expect(attendee).toHaveURL(/\/events$/);
    await attendee.goto('/tickets');
    const ticket = attendee.getByRole('link', { name: new RegExp(fixture.title) });
    await expect(ticket.getByText('Event cancelled')).toBeVisible();
    await ticket.click();
    await expect(attendee.getByText(/This event has been cancelled/)).toBeVisible();
    await expect(attendee.getByRole('img', { name: /QR code/ })).toHaveCount(0);
    await expectAccessible(attendee, 'Ticket for a cancelled event');
  } finally {
    await context.close();
  }
});
