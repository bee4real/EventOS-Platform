// Prepares the TEST database for the end-to-end run: applies migrations, creates a synthetic
// organiser (credentials passed to the tests through process.env) and a published synthetic
// event with free, paid and private ticket types for the attendee journey.
// Uses the backend's own test-database guard, which refuses anything not named *_test.
import { randomBytes, randomUUID } from 'node:crypto';
import { cameraFile, writeQrCameraFile } from './fake-camera.js';
import { GATE_PROJECTS } from './projects.js';
import {
  createConfirmedOrder,
  createUser,
  createUserWithPassword,
  markAccountSetUp,
} from '../../backend/test/db/fixtures.js';
import { createTestDb } from '../../backend/test/db/test-db.js';
import { createOrganiserAccount } from '../../backend/src/users/organisers.js';

// Stage 11 gate journey: a published event owned by the e2e organiser and, for each browser
// project, a set-up gate-staff account (not yet assigned) and one valid ticket whose QR code
// becomes that project's fake camera feed. Everything is synthetic.
async function setUpGate(db, organiser) {
  const title = `E2E Gate Night ${randomUUID().slice(0, 8)}`;
  const [event] = await db('events')
    .insert({
      organiser_id: organiser.id,
      title,
      venue: 'Synthetic Hall, Kilimani',
      starts_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      capacity: 50,
      is_synthetic: true,
    })
    .returning('id');
  const [ticketType] = await db('ticket_types')
    .insert({ event_id: event.id, name: 'Early bird', price_kes: 0, quantity_total: 10 })
    .returning('*');
  await db('events').where({ id: event.id }).update({ status: 'published' });

  const staff = {};
  for (const project of GATE_PROJECTS) {
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const account = await createUserWithPassword(db, 'gate_staff', password, {
      email: `e2e.gate.${randomUUID()}@example.test`,
    });
    await markAccountSetUp(db, account.id);
    const buyerId = await createUser(db, 'attendee');
    const { tickets } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId,
      ticketType,
    });
    writeQrCameraFile(cameraFile(project), tickets[0].qr_token);
    staff[project] = { email: account.email, password };
  }
  process.env.E2E_GATE_EVENT_TITLE = title;
  process.env.E2E_GATE_STAFF = JSON.stringify(staff);
}

// Stage 12 live analytics (TC-05): an Ongoing event owned by the e2e organiser (so the
// dashboard polls; D8) and, for each browser project, an assigned, set-up gate-staff account
// and one valid ticket that the test checks in through the API. Everything is synthetic.
async function setUpAnalytics(db, organiser) {
  const title = `E2E Live Analytics ${randomUUID().slice(0, 8)}`;
  const [event] = await db('events')
    .insert({
      organiser_id: organiser.id,
      title,
      venue: 'Synthetic Arena, Westlands',
      starts_at: new Date(Date.now() + 60 * 60 * 1000),
      capacity: 50,
      is_synthetic: true,
    })
    .returning('id');
  const [ticketType] = await db('ticket_types')
    .insert({ event_id: event.id, name: 'General', price_kes: 0, quantity_total: 10 })
    .returning('*');
  await db('events').where({ id: event.id }).update({ status: 'published' });
  await db('events').where({ id: event.id }).update({ status: 'ongoing' });

  const staff = {};
  for (const project of GATE_PROJECTS) {
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const account = await createUserWithPassword(db, 'gate_staff', password, {
      email: `e2e.analytics.${randomUUID()}@example.test`,
    });
    await markAccountSetUp(db, account.id);
    await db('event_staff').insert({
      event_id: event.id,
      staff_user_id: account.id,
      assigned_by: organiser.id,
    });
    const { tickets } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: await createUser(db, 'attendee'),
      ticketType,
    });
    staff[project] = { email: account.email, password, token: tickets[0].qr_token };
  }
  process.env.E2E_ANALYTICS_EVENT = JSON.stringify({ id: event.id, title });
  process.env.E2E_ANALYTICS_STAFF = JSON.stringify(staff);
}

// Stage 13 forecasting (TC-06, AN-01, AN-04): three completed SYNTHETIC events owned by the
// e2e organiser (10 tickets each; 8, 6 and 7 checked in: a 70% show-up rate), and for each
// browser project an upcoming published event with 10 tickets and an assigned gate-staff
// account. The mobile event starts a day before the desktop one, so the desktop event, once
// completed by its test, is never part of the mobile event's training history (D3).
async function issueFreeTickets(db, ticketType, count) {
  const tickets = [];
  for (let i = 0; i < count; i += 1) {
    const { tickets: issued } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: await createUser(db, 'attendee'),
      ticketType,
    });
    tickets.push(issued[0]);
  }
  return tickets;
}

async function forecastEvent(db, organiser, { title, startsInDays, tickets }) {
  const [event] = await db('events')
    .insert({
      organiser_id: organiser.id,
      title,
      venue: 'Synthetic Courtyard, Lavington',
      starts_at: new Date(Date.now() + startsInDays * 24 * 60 * 60 * 1000),
      capacity: 50,
      is_synthetic: true,
    })
    .returning('id');
  const [ticketType] = await db('ticket_types')
    .insert({ event_id: event.id, name: 'General', price_kes: 0, quantity_total: 20 })
    .returning('*');
  await db('events').where({ id: event.id }).update({ status: 'published' });
  return { id: event.id, issued: await issueFreeTickets(db, ticketType, tickets) };
}

async function assignStaff(db, organiser, eventId, password) {
  const account = await createUserWithPassword(db, 'gate_staff', password, {
    email: `e2e.forecast.${randomUUID()}@example.test`,
  });
  await markAccountSetUp(db, account.id);
  const [assignment] = await db('event_staff')
    .insert({ event_id: eventId, staff_user_id: account.id, assigned_by: organiser.id })
    .returning('id');
  return { account, assignmentId: assignment.id };
}

async function setUpForecast(db, organiser) {
  for (const [index, attended] of [8, 6, 7].entries()) {
    const event = await forecastEvent(db, organiser, {
      title: `E2E Forecast History ${index + 1} ${randomUUID().slice(0, 6)}`,
      startsInDays: 1,
      tickets: 10,
    });
    const { account, assignmentId } = await assignStaff(db, organiser, event.id, 'not-used-123456');
    for (const ticket of event.issued.slice(0, attended)) {
      await db('check_ins').insert({
        ticket_id: ticket.id,
        event_id: event.id,
        assignment_id: assignmentId,
        gate_staff_id: account.id,
        entrance_label: 'Main gate',
      });
    }
    await db('events').where({ id: event.id }).update({ status: 'ongoing' });
    await db('events').where({ id: event.id }).update({ status: 'completed' });
  }

  const targets = {};
  for (const [project, startsInDays] of [
    ['desktop-chromium', 7],
    ['mobile-chromium', 6],
  ]) {
    const title = `E2E Forecast Night ${project.split('-')[0]} ${randomUUID().slice(0, 6)}`;
    const event = await forecastEvent(db, organiser, { title, startsInDays, tickets: 10 });
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const { account } = await assignStaff(db, organiser, event.id, password);
    targets[project] = {
      id: event.id,
      title,
      staff: { email: account.email, password },
      tokens: event.issued.slice(0, 2).map((t) => t.qr_token),
    };
  }
  process.env.E2E_FORECAST_EVENTS = JSON.stringify(targets);
}

// Stage 14 phase 1 (TKT-02): one registered synthetic attendee per browser project, to
// receive a complimentary ticket from the organiser.
async function setUpComplimentary(db) {
  const attendees = {};
  for (const project of GATE_PROJECTS) {
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const account = await createUserWithPassword(db, 'attendee', password, {
      email: `e2e.guest.${randomUUID()}@example.test`,
    });
    attendees[project] = { email: account.email, password };
  }
  process.env.E2E_COMPLIMENTARY_ATTENDEES = JSON.stringify(attendees);
}

// Stage 14 phase 2 (R1): per browser project, a set-up gate-staff account CREATED by the e2e
// organiser (its setup code was issued by them and used) and assigned only to one of that
// organiser's published events, so the organiser may give it a recovery code.
async function setUpRecovery(db, organiser) {
  const accounts = {};
  for (const project of GATE_PROJECTS) {
    const title = `E2E Recovery Night ${project.split('-')[0]} ${randomUUID().slice(0, 6)}`;
    const [event] = await db('events')
      .insert({
        organiser_id: organiser.id,
        title,
        venue: 'Synthetic Pavilion, Parklands',
        starts_at: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
        capacity: 20,
        is_synthetic: true,
      })
      .returning('id');
    await db('events').where({ id: event.id }).update({ status: 'published' });
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const account = await createUserWithPassword(db, 'gate_staff', password, {
      email: `e2e.recovery.${randomUUID()}@example.test`,
    });
    const [code] = await db('account_setup_codes')
      .insert({
        user_id: account.id,
        created_by: organiser.id,
        code_hash: randomBytes(32),
        expires_at: db.raw("now() + interval '72 hours'"),
      })
      .returning('id');
    await db('account_setup_codes')
      .where({ id: code.id })
      .update({ used_at: db.raw('now()') });
    await db('event_staff').insert({
      event_id: event.id,
      staff_user_id: account.id,
      assigned_by: organiser.id,
    });
    accounts[project] = { eventId: event.id, email: account.email, password };
  }
  process.env.E2E_RECOVERY_STAFF = JSON.stringify(accounts);
}

// Stage 14 phase 3: per browser project, a published event (cancelled by its test) with one
// attendee holding a free ticket for it.
async function setUpCancellation(db, organiser) {
  const fixtures = {};
  for (const project of GATE_PROJECTS) {
    const title = `E2E Cancelled Night ${project.split('-')[0]} ${randomUUID().slice(0, 6)}`;
    const [event] = await db('events')
      .insert({
        organiser_id: organiser.id,
        title,
        venue: 'Synthetic Terrace, Westlands',
        starts_at: new Date(Date.now() + 12 * 24 * 60 * 60 * 1000),
        capacity: 20,
        is_synthetic: true,
      })
      .returning('id');
    const [ticketType] = await db('ticket_types')
      .insert({ event_id: event.id, name: 'Community', price_kes: 0, quantity_total: 10 })
      .returning('*');
    await db('events').where({ id: event.id }).update({ status: 'published' });
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const attendee = await createUserWithPassword(db, 'attendee', password, {
      email: `e2e.cancelled.${randomUUID()}@example.test`,
    });
    await createConfirmedOrder(db, { kind: 'free_claim', buyerId: attendee.id, ticketType });
    fixtures[project] = { eventId: event.id, title, email: attendee.email, password };
  }
  process.env.E2E_CANCELLATION = JSON.stringify(fixtures);
}

export default async function globalSetup() {
  const db = createTestDb();
  try {
    await db.migrate.latest();
    const email = `e2e.organiser.${randomUUID()}@example.test`;
    const password = `e2e-${randomBytes(12).toString('base64url')}`;
    const organiser = await createOrganiserAccount(db, {
      email,
      fullName: 'Wanjiru E2E Organiser',
      password,
    });
    process.env.E2E_ORGANISER_EMAIL = email;
    process.env.E2E_ORGANISER_PASSWORD = password;

    const title = `E2E Garden Concert ${randomUUID().slice(0, 8)}`;
    const [event] = await db('events')
      .insert({
        organiser_id: organiser.id,
        title,
        venue: 'Synthetic Gardens, Karen',
        starts_at: new Date(Date.now() + 21 * 24 * 60 * 60 * 1000),
        capacity: 300,
        is_synthetic: true,
      })
      .returning('id');
    await db('ticket_types').insert([
      { event_id: event.id, name: 'Community', price_kes: 0, quantity_total: 100 },
      {
        event_id: event.id,
        name: 'VIP',
        description: 'Front-row seating.',
        price_kes: 2500,
        quantity_total: 50,
      },
      {
        event_id: event.id,
        name: 'Guest list',
        price_kes: 0,
        is_public: false,
        quantity_total: 10,
      },
    ]);
    await db('events').where({ id: event.id }).update({ status: 'published' });
    process.env.E2E_PUBLIC_EVENT_TITLE = title;

    await setUpGate(db, organiser);
    await setUpAnalytics(db, organiser);
    await setUpForecast(db, organiser);
    await setUpComplimentary(db);
    await setUpRecovery(db, organiser);
    await setUpCancellation(db, organiser);
  } finally {
    await db.destroy();
  }
}
