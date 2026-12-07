// End-to-end: an organiser signs in, creates an event, publishes it, edits it and walks it
// through the lifecycle, with axe-core accessibility checks (WCAG 2.2 AA tags) in both
// themes. Runs against the TEST database only (see playwright.config.js).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function expectAccessible(page, label) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    // Measure settled states: finite animations (e.g. the wordmark reveal) must finish first,
    // or axe can catch text mid-fade. Infinite ones (loading pulses) are ignored.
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

async function signIn(page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(process.env.E2E_ORGANISER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_ORGANISER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your events' })).toBeVisible();
}

function nextMonthAt(hour) {
  const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:00`;
}

test('organiser creates, publishes, edits and completes an event', async ({ page }, testInfo) => {
  // One long journey with many accessibility scans: allow more than the 30 s default.
  test.setTimeout(90_000);
  const title = `E2E Rooftop Sessions ${testInfo.project.name} ${Date.now()}`;

  await page.goto('/login');
  await expectAccessible(page, 'Sign-in page');
  await signIn(page);
  await expectAccessible(page, 'Events dashboard');

  // Create a draft.
  await page
    .getByRole('link', { name: /new event|create an event/i })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Create an event' })).toBeVisible();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Give your event a name.')).toBeVisible();
  await expectAccessible(page, 'Create form with errors');

  await page.getByLabel('Event name').fill(title);
  await page.getByLabel('Venue').fill('Synthetic Venue, Westlands');
  await page.getByLabel('Starts').fill(nextMonthAt(18));
  await page.getByLabel('Ends (optional)').fill(nextMonthAt(23));
  await page.getByLabel('Capacity').fill('250');
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Draft saved. Publish it when you’re ready.')).toBeVisible();
  await expectAccessible(page, 'Event detail (draft)');

  // Ticket types (Stage 8): a paid public type and a free private guest list.
  const tickets = page.getByRole('region', { name: 'Tickets' });
  await expect(tickets.getByText('No ticket types yet')).toBeVisible();
  await tickets.getByRole('button', { name: 'Add your first ticket type' }).click();
  const addDialog = page.getByRole('dialog', { name: 'Add a ticket type' });
  await addDialog.getByLabel('Name').fill('Regular');
  await addDialog.getByLabel('Description (optional)').fill('General admission');
  await addDialog.getByLabel('Price per ticket (KES)').fill('1500');
  await addDialog.getByLabel('Number of tickets').fill('300');
  await addDialog.getByRole('button', { name: 'Add ticket type' }).click();
  await expect(
    addDialog.getByText('Only 250 people fit within the event’s capacity.'),
  ).toBeVisible();
  await expectAccessible(page, 'Ticket type dialog with errors');
  await addDialog.getByLabel('Number of tickets').fill('200');
  await addDialog.getByRole('button', { name: 'Add ticket type' }).click();
  await expect(page.getByText('Regular added.')).toBeVisible();

  await tickets.getByRole('button', { name: 'Add ticket type' }).click();
  const guestDialog = page.getByRole('dialog', { name: 'Add a ticket type' });
  await guestDialog.getByLabel('Name').fill('Guest list');
  await guestDialog.getByRole('radio', { name: /Free/ }).check();
  await guestDialog.getByRole('radio', { name: /Private/ }).check();
  await guestDialog.getByLabel('Number of tickets').fill('20');
  await guestDialog.getByRole('button', { name: 'Add ticket type' }).click();
  await expect(page.getByText('Guest list added.')).toBeVisible();

  const list = tickets.getByRole('list', { name: 'Ticket types' });
  await expect(list.getByText('KES 1,500')).toBeVisible();
  await expect(list.getByText('Private')).toBeVisible();
  await expect(tickets.getByText(/220 of 250 places allocated/)).toBeVisible();
  await expectAccessible(page, 'Event detail with ticket types');

  // Publish.
  await page.getByRole('button', { name: 'Publish event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Publish this event?' });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, 'Publish confirmation');
  await dialog.getByRole('button', { name: 'Publish event' }).click();
  await expect(page.getByText('Your event is live.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start now' })).toBeVisible();

  // Edit while published.
  await page.getByRole('link', { name: 'Edit details' }).click();
  await page.getByLabel('Capacity').fill('300');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('300 people')).toBeVisible();

  // Ongoing locks editing; then complete.
  await page.getByRole('button', { name: 'Start now' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start now' }).click();
  await expect(page.getByRole('link', { name: 'Edit details' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm completion' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm completion' }).click();
  await expect(page.getByText('There’s nothing more to do here.')).toBeVisible();

  // Back on the dashboard, the event shows as completed.
  await page.getByRole('link', { name: 'All events' }).click();
  const card = page.getByRole('link', { name: new RegExp(title) });
  await expect(card).toBeVisible();
  await expect(card.getByText('Completed')).toBeVisible();

  // Signing out returns to sign-in, and the dashboard is no longer reachable.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/organiser/events');
  // Protected pages send signed-out visitors to sign-in, remembering where they were going.
  await expect(page).toHaveURL(/\/login\?next=%2Forganiser%2Fevents$/);
});
