// The API's route modules, mounted by createApp behind the security middleware. Shared by
// server.js and the integration tests so both run the same routes.
import {
  createAnalyticsOverviewRouter,
  createEventAnalyticsRouter,
} from './analytics/analytics.routes.js';
import { createMyTicketsRouter, createPublicEventsRouter } from './attendee/attendee.routes.js';
import { createAuthRouter } from './auth/auth.routes.js';
import { createLoginRateLimiter } from './auth/rate-limit.js';
import { createOrganiserEventsRouter } from './events/organiser-events.routes.js';
import { createEventForecastRouter } from './forecasts/forecasts.routes.js';
import { createForecastService } from './forecasts/forecasts.service.js';
import { createGateRouter, createOrganiserStaffRouter } from './gate/gate.routes.js';
import {
  createCheckoutRouter,
  createMyOrdersRouter,
  createOrganiserPaymentChecksRouter,
  createOrganiserRefundsRouter,
  createStkCallbackRouter,
} from './payments/payments.routes.js';
import { createPaymentsService } from './payments/payments.service.js';
import { createAdminRouter, createPublicPlatformRouter } from './admin/admin.routes.js';
import { createEventImagesRouter } from './events/event-images.routes.js';
import { createSessionsRouter } from './events/sessions.routes.js';
import { createMediaRouter } from './media/media.service.js';
import {
  createInboxRouter,
  createOrganiserConversationsRouter,
  createParticipantConversationRouter,
} from './messages/messages.routes.js';
import { createNotificationPreferencesRouter } from './notifications/notifications.routes.js';
import {
  createFollowingRouter,
  createOwnProfileRouter,
  createPublicProfilesRouter,
} from './profiles/profiles.routes.js';
import { createOrganiserContextRouter, createTeamRouter } from './team/team.routes.js';
import { createUpgradesRouter } from './tickets/upgrades.routes.js';
import { createComplimentaryRouter } from './ticket-types/complimentary.routes.js';
import { createOrganiserTicketTypesRouter } from './ticket-types/organiser-ticket-types.routes.js';
import { createStaffRouter } from './users/staff.routes.js';
import { createVenueSearch, createVenueSearchRouter } from './venues/venue-search.js';

export function createApiRouters({
  auth,
  db,
  now = () => new Date(),
  loginLimiter = createLoginRateLimiter({ now }),
  // Without Daraja configuration, checkout answers 503 and everything else still works.
  payments = createPaymentsService({ db }),
  // Without an analytics service, forecasts answer "unavailable"; nothing else changes.
  forecasts = createForecastService({ db, now }),
  // FB-03: OpenStreetMap venue search (replaceable in tests; never called by them for real).
  venueSearch = createVenueSearch(),
}) {
  return [
    ['/auth', createAuthRouter({ auth, db, limiter: loginLimiter, now })],
    ['/staff', createStaffRouter({ auth, db, now })],
    ['/media', createMediaRouter({ db })],
    ['/', createPublicPlatformRouter({ db })],
    ['/admin', createAdminRouter({ db, auth, now })],
    ['/organiser/events/:eventId/sessions', createSessionsRouter({ db })],
    ['/me/conversations', createInboxRouter({ db })],
    ['/me/notifications', createNotificationPreferencesRouter({ db })],
    ['/organiser/events/:eventId/conversations', createOrganiserConversationsRouter({ db })],
    ['/events', createParticipantConversationRouter({ db })],
    ['/gate/events', createParticipantConversationRouter({ db })],
    ['/organisers', createPublicProfilesRouter({ db })],
    ['/me/following', createFollowingRouter({ db })],
    ['/organiser', createOrganiserContextRouter({ db })],
    ['/organiser/team', createTeamRouter({ db, auth, now })],
    ['/organiser/profile', createOwnProfileRouter({ db })],
    ['/organiser/venues', createVenueSearchRouter({ db, venueSearch })],
    ['/organiser/events/:eventId/images', createEventImagesRouter({ db })],
    ['/organiser/events/:eventId', createUpgradesRouter({ db, payments })],
    ['/organiser/events/:eventId/ticket-types', createOrganiserTicketTypesRouter({ db })],
    ['/organiser/events/:eventId/complimentary', createComplimentaryRouter({ db })],
    ['/organiser/events/:eventId/refunds', createOrganiserRefundsRouter({ db, payments })],
    [
      '/organiser/events/:eventId/payment-checks',
      createOrganiserPaymentChecksRouter({ db, payments }),
    ],
    ['/organiser/events/:eventId/analytics', createEventAnalyticsRouter({ db })],
    ['/organiser/events/:eventId/forecast', createEventForecastRouter({ db, forecasts })],
    ['/organiser/analytics', createAnalyticsOverviewRouter({ db, forecasts })],
    ['/organiser/events', createOrganiserEventsRouter({ db, now, forecasts })],
    ['/events', createCheckoutRouter({ payments })],
    ['/events', createPublicEventsRouter({ db })],
    ['/me/tickets', createMyTicketsRouter({ db })],
    ['/me/orders', createMyOrdersRouter({ payments })],
    ['/payments/stk', createStkCallbackRouter({ payments })],
    ['/organiser/events/:eventId/staff', createOrganiserStaffRouter({ db, auth })],
    ['/gate', createGateRouter({ db, auth, payments, now })],
  ];
}
