// User-facing copy, kept in one place so a second language can be added later (DEF-08).
// Voice: friendly, approachable, conversational, helpful.

export const STATUS = {
  draft: { label: 'Draft', description: 'Only you can see it.' },
  published: {
    label: 'Published',
    description: 'Visible to attendees. It starts automatically at its start time.',
  },
  ongoing: { label: 'Ongoing', description: 'Happening now.' },
  completed: { label: 'Completed', description: 'All wrapped up.' },
  cancelled: { label: 'Cancelled', description: 'Called off. This can’t be undone.' },
};

// What each lifecycle action is called, and how it is confirmed.
export const TRANSITIONS = {
  published: {
    action: 'Publish event',
    confirmTitle: 'Publish this event?',
    confirmBody:
      'Attendees will be able to find it. You can still edit the details until it starts.',
    done: 'Your event is live.',
  },
  ongoing: {
    action: 'Start now',
    confirmTitle: 'Start the event early?',
    confirmBody:
      'It would start automatically at its start time. Starting now locks the details (you can still extend the end time).',
    done: 'Event marked as ongoing.',
  },
  completed: {
    action: 'Confirm completion',
    confirmTitle: 'Has the event finished?',
    confirmBody:
      'Completing ends every gate staff member’s access to this event and signs out those with no other event. Records of check-ins and scans are kept. Completed events can’t be reopened.',
    done: 'Event completed. Nice work!',
  },
  cancelled: {
    action: 'Cancel event',
    confirmTitle: 'Cancel this event?',
    confirmBody: 'Cancelling is permanent. The event can’t be published or reopened afterwards.',
    done: 'Event cancelled.',
  },
};

// What the gate screen says for each scan result (QR-01 to QR-04, ACC-04). Every result has
// its own headline and icon, so colour is never the only signal. `admit` is the one result
// that lets someone in.
export const SCAN_RESULT_COPY = {
  accepted: { admit: true, headline: 'Admit', detail: 'Ticket checked in. Welcome them in!' },
  already_used: {
    admit: false,
    headline: 'Already used',
    detail: 'This ticket was checked in earlier. Don’t admit it again.',
  },
  ticket_cancelled: {
    admit: false,
    headline: 'Cancelled ticket',
    detail: 'This ticket was cancelled and isn’t valid for entry.',
  },
  invalid_token: {
    admit: false,
    headline: 'Not a valid ticket',
    detail: 'This code isn’t an EventOS ticket. Ask to see the ticket in My tickets.',
  },
  wrong_event: {
    admit: false,
    headline: 'Wrong event',
    detail: 'This ticket is for a different event.',
  },
  event_not_open: {
    admit: false,
    headline: 'Check-in isn’t open',
    detail: 'This event isn’t accepting check-ins right now.',
  },
  // FB-12: the original of an upgraded ticket.
  ticket_replaced: {
    admit: false,
    headline: 'Replaced ticket',
    detail: 'This ticket was upgraded. Ask for the new ticket in My tickets.',
  },
  // Online only (QR-07): when the scan never reached EventOS, nothing was checked.
  offline: {
    admit: false,
    headline: 'Not checked',
    detail: 'No connection, so this ticket wasn’t checked. Reconnect and scan it again.',
  },
};

// Organiser analytics (Stage 12). Measured figures only: forecasts arrive in Stage 13 and
// will always be labelled as estimates (AN-05).
export const ANALYTICS = {
  kinds: {
    paid: 'Paid',
    free: 'Free',
    complimentary: 'Complimentary',
  },
  liveNote: 'Updates every few seconds while the event is live.',
  staticNote: 'Figures as of the time shown. Reload for the latest.',
  synthetic: {
    label: 'Synthetic data',
    detail: 'This is test data, not a real event. Don’t treat these figures as real results.',
  },
  noShowPending: 'The no-show rate appears once you mark the event as completed.',
  notCheckedInLabel: (final) => (final ? 'No-shows' : 'Not checked in yet'),
  attendanceSource: 'Counted from actual check-ins at the gate.',
  revenueNote:
    'Gross revenue from confirmed M-Pesa payments. Free and complimentary tickets aren’t revenue, and refunds due aren’t subtracted.',
  complimentaryValueNote: 'What complimentary tickets would have cost. This isn’t income.',
  cancelledEventNote:
    'This event was cancelled. Any money already collected is shown as it was received; how those tickets are handled hasn’t been decided yet.',
  sparseNote: 'Check-ins are spread over a long time, so only intervals with check-ins are listed.',
  empty: {
    checkIns: 'No check-ins yet. Arrivals will show up here as gate staff scan tickets.',
    ticketTypes: 'This event has no ticket types yet, so there’s nothing to report on sales.',
    overview: 'No events to show for these dates. Try a wider range, or clear the dates.',
  },
};

// Attendance forecasts (Stage 13; AN-01, AN-04, AN-05, D1, D2). Always estimates, never
// guarantees; the method, training data and limits are always shown.
export const FORECAST = {
  title: 'Expected attendance',
  estimate: 'Estimate',
  disclaimer: 'This is an estimate, not a guarantee.',
  fallbackLabel: 'Indicative estimate — based on simulated data, not your event history',
  fallbackDetail:
    'You have fewer than 3 completed events with check-in data, so this uses a model trained on simulated events. It gets more useful as your own history grows.',
  noRange:
    'We can’t calculate a reliable range yet. That needs at least 20 past events to check the forecast against.',
  noRangeSynthetic:
    'Ranges are only calculated from real event history, so none is shown for synthetic test events.',
  rangeLabel: (low, high) => `Likely between ${low} and ${high} people (80% range).`,
  methods: {
    baseline: 'Historical average',
    ridge: 'Ridge regression',
    synthetic_prior: 'Simulated-data model',
  },
  sources: {
    own_real: (n) => `your ${n} completed ${n === 1 ? 'event' : 'events'}`,
    own_synthetic: (n) => `your ${n} completed synthetic test ${n === 1 ? 'event' : 'events'}`,
    synthetic_prior: (n) => `${n} simulated events`,
  },
  excluded: {
    cancelled: 'cancelled',
    not_completed: 'not completed',
    no_check_in_data: 'no check-in data',
    no_tickets_at_start: 'no tickets at the start',
  },
  howCalculated: [
    'The forecast predicts what share of tickets issued so far will be checked in, from past events of yours that have finished.',
    'Past events are measured as they stood when check-in began: tickets issued later are left out. A ticket that was valid then but cancelled later counts as not attending, because the forecast couldn’t have known.',
    'Ticket prices aren’t used, and capacity only caps the estimate.',
  ],
  frozen:
    'Check-in has started, so this forecast is frozen. It’s the one we’ll compare with what actually happened.',
  throttled:
    'Ticket numbers have changed. Forecasts update at most once a minute, so reopen this page shortly for a fresh one.',
  notPublished: 'Forecasts start once the event is published.',
  noForecastBeforeStart:
    'No forecast was made before this event started, so there’s nothing to compare.',
  unavailable: 'Forecasts aren’t available right now. Your other figures aren’t affected.',
  noTicketsYet: 'No tickets have been issued yet, so the estimate is zero for now.',
  comparisonTitle: 'Forecast vs actual',
  accuracyTitle: 'Forecast accuracy',
  accuracyEmpty:
    'No completed events with a forecast yet. Accuracy appears here after your next event.',
  accuracySynthetic: 'Synthetic test events (simulated, not real-world results)',
};

// Account recovery (Stage 14 phase 2; OPEN-16). R4: no support contact is invented; people are
// pointed to their organiser (gate staff) or the EventOS project operator.
export const RECOVERY = {
  forgotLink: 'Forgot your password?',
  intro:
    'Enter the one-time recovery code you were given and choose a new password. Gate staff get a code from their event organiser; everyone else from the EventOS project operator, who will first confirm it’s really you.',
  codeHint:
    'It works once. Codes from an organiser last 24 hours; from the project operator, 1 hour.',
  done: (firstName) => `Password reset. Welcome back, ${firstName}!`,
  confirmTitle: (name) => `Give ${name} a recovery code?`,
  confirmBody:
    'Use this if they’ve forgotten their password. The code replaces any earlier one and lasts 24 hours. Their password doesn’t change until they use it, and then they’re signed out everywhere else.',
  codeTitle: 'One-time recovery code',
  codeHelp: (expires) =>
    `Share it with them privately. They choose “Forgot your password?” on the sign-in page and enter their email, this code and a new password. It works once and expires ${expires}. We won’t show it again.`,
};

// Cancelled events (Stage 14 phase 3; OPEN-10 decision 3). EventOS never refunds anyone
// automatically; organisers refund paid tickets themselves through M-Pesa.
export const CANCELLATION = {
  summaryTitle: 'What this affects',
  noTickets: 'No tickets have been issued yet.',
  refundNote:
    'EventOS won’t refund anyone automatically. After cancelling, you’ll find a list of paid tickets to refund yourself through M-Pesa on this page.',
  inProgress: (n) =>
    `${n} M-Pesa ${n === 1 ? 'payment is' : 'payments are'} still in progress. If ${n === 1 ? 'it goes' : 'they go'} through, ${n === 1 ? 'it' : 'they'} will appear in the refund list too.`,
  refundsTitle: 'Paid tickets to refund',
  refundsIntro:
    'These customers paid with M-Pesa for this cancelled event. Refund them yourself through M-Pesa using the receipt number; EventOS doesn’t send refunds and won’t mark them as done.',
  refundsEmpty: 'No paid tickets to refund.',
  attendeeBadge: 'Event cancelled',
  attendeeNotice:
    'This event has been cancelled, so this ticket can’t be used. If you paid for it, contact the event organiser about a refund.',
};

// FB-20: event categories (values match the backend list).
export const CATEGORIES = {
  live_music: 'Live music',
  food_drink: 'Food & drink',
  educational: 'Educational',
  entertainment: 'Entertainment',
  arts_culture: 'Arts & culture',
  sports_fitness: 'Sports & fitness',
  business_networking: 'Business & networking',
  community: 'Community',
  nightlife: 'Nightlife',
  other: 'Other',
};

// FB-14: what each sub-organiser permission allows (owner-only actions are never listed).
export const PERMISSIONS = {
  'events.edit': ['Edit event details', 'Change names, times, venue, photos and categories.'],
  'events.status': [
    'Publish and run events',
    'Publish, start and confirm completion (not cancel).',
  ],
  'tickets.complimentary': ['Issue complimentary tickets', 'Give free tickets to guests.'],
  'tickets.manage': ['Manage ticket types', 'Create and change ticket types and prices.'],
  'staff.manage': ['Manage gate staff', 'Create gate staff accounts and assign them.'],
  'analytics.view': ['View analytics and activity', 'See dashboards, reports and live activity.'],
  'messages.reply': ['Reply to messages', 'Chat with attendees and gate staff.'],
};

// FB-01: social platforms an organiser can link (names only; no brand logos).
export const SOCIAL_LABELS = {
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  x: 'X',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  threads: 'Threads',
};

export const ROLE_LABELS = {
  organiser: 'Organiser',
  sub_organiser: 'Team member',
  admin: 'Administrator',
  gate_staff: 'Gate staff',
  attendee: 'Attendee',
};

// Server error codes -> friendly messages.
export const ERRORS = {
  gate_sales_disabled: 'Gate sales are switched off for this event. Ask the organiser.',
  ticket_not_transferable:
    'This ticket can’t be passed on (it may be used, cancelled or upgraded).',
  transfer_to_self: 'That’s your own account. Enter the other person’s email.',
  upgrade_in_progress:
    'An upgrade payment for this ticket is already waiting. Try again in 5 minutes.',
  ticket_not_upgradable:
    'This ticket can’t be upgraded (it may be used, cancelled or a group ticket).',
  upgrade_not_more_expensive: 'Choose a ticket type that costs more than this ticket.',
  group_size_locked: 'People per ticket can’t change once tickets have been taken.',
  event_not_open: 'This event isn’t open for check-in or sales right now.',
  owner_only: 'Only the main organiser account can do that.',
  permission_denied: 'Your team role doesn’t include this. Ask the main organiser.',
  invalid_image: 'That file isn’t an image we can use. Try a JPG, PNG, WebP or AVIF photo.',
  image_too_small: 'That image is too small. Use a larger photo.',
  image_too_large: 'That image is over 8 MB. Use a smaller file.',
  payload_too_large: 'That file is over 8 MB. Use a smaller file.',
  unsupported_image_type: 'Use a JPG, PNG, WebP or AVIF image.',
  too_many_images: 'An event can have up to 8 photos. Remove one first.',
  venue_search_unavailable: 'Venue search isn’t available right now. Type the venue name instead.',
  member_revoked: 'This team member’s access has been removed.',
  member_active: 'This team member already has access.',
  invalid_credentials: 'That email and password don’t match an account. Please try again.',
  too_many_attempts: 'Too many attempts. Please wait a few minutes and try again.',
  event_start_in_past: 'The start time needs to be in the future.',
  event_not_editable: 'This event has started, so its details can no longer be changed.',
  ticket_types_locked: 'This event has ended or been cancelled, so its tickets can’t be changed.',
  conversation_closed: 'This event has ended, so the conversation is closed.',
  request_pending: 'You’ve already asked for this event to be featured. The team will reply soon.',
  already_top_pick: 'This event is already a Top Pick.',
  top_picks_full: 'Top Picks already has 12 events. Remove one first.',
  request_reviewed: 'Someone has already answered this request.',
  last_admin: 'There must always be at least one active administrator.',
  cannot_deactivate_self: 'You can’t deactivate your own account.',
  invalid_status_transition: 'That change isn’t possible from the event’s current status.',
  capacity_below_ticket_types: 'Capacity can’t be lower than the tickets already set up.',
  ticket_type_name_taken: 'This event already has a ticket type with that name.',
  exceeds_event_capacity: 'That would take the tickets past the event’s capacity.',
  quantity_below_allocated: 'The quantity can’t be lower than the tickets already taken.',
  ticket_type_in_use: 'Tickets of this type have already been taken, so it can’t be deleted.',
  already_claimed: 'You already have a free ticket of this type. Find it in My tickets.',
  sold_out: 'Sorry, these tickets have just sold out.',
  ticket_type_not_free: 'This ticket isn’t free.',
  pending_order_exists: 'You already have a payment in progress. Finish or let it expire first.',
  order_total_too_high:
    'That’s more than M-Pesa allows in one payment (KES 250,000). Choose fewer tickets.',
  not_enough_tickets: 'There aren’t enough tickets left for that many. Try fewer.',
  attendee_not_found:
    'There’s no attendee account with that email. Ask them to create an EventOS account first, then try again.',
  event_not_issuable:
    'Complimentary tickets can’t be issued for an event that has ended or was cancelled.',
  ticket_type_not_found: 'That ticket type no longer exists. Refresh the page and try again.',
  ticket_type_free: 'This ticket is free, so there’s nothing to pay.',
  too_many_payment_prompts:
    'Too many M-Pesa prompts have been sent recently. Please wait 15 minutes.',
  too_many_payment_attempts: 'You’ve used all three tries for this order.',
  payment_in_progress: 'A payment prompt is already waiting on your phone.',
  order_not_payable: 'This order can no longer be paid. Please start again.',
  payments_unavailable: 'M-Pesa payments aren’t available right now. Please try again later.',
  invalid_phone: 'Enter a Safaricom number, like 0712 345 678.',
  already_assigned: 'This person is already on the gate team for this event.',
  staff_not_found:
    'There’s no gate staff account with that email. Create one below, then add them.',
  event_not_assignable: 'This event has ended, so its gate team can no longer change.',
  assignment_already_revoked: 'This person’s access was already removed.',
  email_taken: 'There’s already an account with this email.',
  invalid_setup_code:
    'That email and setup code don’t match, or the code has expired. Ask your organiser for a new one.',
  setup_already_completed: 'This account is already set up. Sign in instead.',
  invalid_recovery_code:
    'That email and recovery code don’t match, or the code has expired or was already used. Ask for a new one.',
  recovery_not_allowed:
    'You can only give recovery codes to staff you created who work only on your events. Ask the EventOS project operator instead.',
  staff_setup_incomplete:
    'They haven’t finished setting up their account yet, so give them a new setup code instead.',
  account_inactive: 'This account isn’t active.',
  recovery_code_conflict: 'Another code was being made at the same time. Please try again.',
  try_again: 'That’s busy right now. Please try again in a moment.',
  not_found: 'We couldn’t find that event.',
  unauthenticated: 'Your session has ended. Please sign in again.',
  forbidden: 'You don’t have access to that.',
  validation_failed: 'Some details need another look.',
  network: 'We couldn’t reach EventOS. Check your connection and try again.',
  default: 'Something went wrong on our side. Please try again.',
};

export const errorMessage = (error) =>
  ERRORS[error?.code] ?? (error instanceof TypeError ? ERRORS.network : ERRORS.default);
