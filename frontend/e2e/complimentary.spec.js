// End-to-end: complimentary tickets (Stage 14 phase 1; TKT-02, TKT-03). The organiser gives a
// private "Guest list" ticket to a registered attendee by email; the attendee then finds it in
// My Tickets. axe-core runs in both themes. TEST database only; all data is synthetic.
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

test('organiser gives a guest-list ticket that appears in the attendee’s My Tickets', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const title = process.env.E2E_PUBLIC_EVENT_TITLE;
  const guest = JSON.parse(process.env.E2E_COMPLIMENTARY_ATTENDEES)[testInfo.project.name];

  await signIn(page, process.env.E2E_ORGANISER_EMAIL, process.env.E2E_ORGANISER_PASSWORD);
  await expect(page).toHaveURL(/\/organiser\/events$/);
  await page.getByRole('link', { name: new RegExp(title) }).click();

  const section = page.getByRole('region', { name: 'Complimentary tickets' });
  await section.getByRole('button', { name: 'Issue complimentary tickets' }).click();
  const dialog = page.getByRole('dialog', { name: 'Issue complimentary tickets' });
  const type = dialog.getByLabel('Ticket type');
  const guestList = (await type.locator('option', { hasText: 'Guest list' }).textContent()).trim();
  await type.selectOption({ label: guestList });
  await dialog.getByLabel('Attendee’s email').fill(guest.email);
  await expectAccessible(page, 'Issue complimentary tickets dialog');
  await dialog.getByRole('button', { name: 'Issue tickets' }).click();

  await expect(page.getByText(`1 Guest list ticket sent to ${guest.email}.`)).toBeVisible();
  await expect(
    section.getByRole('list', { name: 'Issued complimentary tickets' }).getByText(guest.email),
  ).toBeVisible();
  await expectAccessible(page, 'Event page with complimentary tickets');

  // The attendee, in their own browser, finds the ticket in My Tickets.
  const context = await browser.newContext();
  try {
    const attendee = await context.newPage();
    await signIn(attendee, guest.email, guest.password);
    await expect(attendee).toHaveURL(/\/events$/); // signed in (attendees land on /events)
    await attendee.goto('/tickets');
    const ticket = attendee.getByRole('link', { name: new RegExp(title) }).first();
    await expect(ticket).toBeVisible();
    await expect(ticket.getByText('Guest list')).toBeVisible();
  } finally {
    await context.close();
  }
});
