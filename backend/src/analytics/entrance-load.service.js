// FB-09 entrance load monitoring and alerts, for the organiser and the gate team.
//
// Looks at check-ins in the last `alert_window_minutes` (database time) and applies the
// organiser's explainable rules (migration 017):
//   share rule — with 2+ entrances in use and at least alert_min_arrivals arrivals in the
//                window, one entrance takes alert_share_pct % or more of them;
//   rate rule  — (optional) one entrance admits alert_rate_per_window people or more.
// These are configurable operational warnings, NOT scientifically established safety limits;
// EventOS does not predict crowd incidents or guarantee safety. Each new warning is written
// to the activity log once per window (organiser feed; email notifications use the same entry).
import { HttpError } from '../http/errors.js';

const pct = (part, whole) => (whole > 0 ? part / whole : 0);

export function createEntranceLoadService({ db }) {
  return Object.freeze({
    async current(eventId) {
      const knex = db();
      const event = await knex('events')
        .where({ id: eventId })
        .first(
          'status',
          'alert_window_minutes',
          'alert_share_pct',
          'alert_min_arrivals',
          'alert_rate_per_window',
        );
      if (!event) throw new HttpError(404, 'not_found');
      const windowMinutes = event.alert_window_minutes;
      const { rows } = await knex.raw(
        `SELECT label,
                sum(in_window)::int AS in_window,
                sum(total)::int AS total,
                count(DISTINCT staff) FILTER (WHERE recent_staff)::int AS staff_scanning
           FROM (
             SELECT entrance_label AS label,
                    (checked_in_at > now() - make_interval(mins => ?))::int AS in_window,
                    1 AS total, gate_staff_id AS staff,
                    checked_in_at > now() - make_interval(mins => ?) AS recent_staff
               FROM check_ins WHERE event_id = ?
             UNION ALL
             SELECT entrance_label, 0, 0, gate_staff_id, true
               FROM scan_attempts
              WHERE event_id = ? AND scanned_at > now() - make_interval(mins => ?)
           ) x
          GROUP BY label
          ORDER BY label`,
        [windowMinutes, windowMinutes, eventId, eventId, windowMinutes],
      );
      const inWindow = rows.reduce((sum, r) => sum + r.in_window, 0);
      const active = rows.filter((r) => r.in_window > 0 || r.staff_scanning > 0);
      const shareRuleOn = active.length >= 2 && inWindow >= event.alert_min_arrivals;

      const entrances = rows.map((r) => {
        const share = pct(r.in_window, inWindow);
        const shareAlert = shareRuleOn && share * 100 >= event.alert_share_pct;
        const rateAlert =
          event.alert_rate_per_window !== null && r.in_window >= event.alert_rate_per_window;
        return {
          label: r.label,
          arrivalsInWindow: r.in_window,
          shareOfWindow: inWindow ? share : null,
          perMinute: Math.round((r.in_window / windowMinutes) * 10) / 10,
          staffScanning: r.staff_scanning,
          totalAdmitted: r.total,
          warning: shareAlert || rateAlert,
          rules: [...(shareAlert ? ['share'] : []), ...(rateAlert ? ['rate'] : [])],
        };
      });

      // Practical suggestions: move new arrivals to the quietest entrance in use, add a
      // scanner where it is busy, or open another entrance when only one is in use.
      const busy = entrances.filter((e) => e.warning);
      const quietest = [...entrances]
        .filter((e) => !e.warning)
        .sort((a, b) => a.arrivalsInWindow - b.arrivalsInWindow)[0];
      const suggestions = [];
      for (const e of busy) {
        if (quietest) suggestions.push({ kind: 'redirect', from: e.label, to: quietest.label });
        suggestions.push({ kind: 'add_staff', entrance: e.label, staffScanning: e.staffScanning });
        if (entrances.length === 1) suggestions.push({ kind: 'open_entrance', entrance: e.label });
      }

      // Log each new warning once per window (never forged by clients: server-side only).
      for (const e of busy) {
        await knex.raw(
          `SELECT log_event_activity(?, NULL, 'system', 'entrance.load_warning', ?::jsonb)
            WHERE NOT EXISTS (
              SELECT 1 FROM activity_log
               WHERE event_id = ? AND action = 'entrance.load_warning'
                 AND details->>'entrance' = ?
                 AND occurred_at > now() - make_interval(mins => ?))`,
          [
            eventId,
            JSON.stringify({
              entrance: e.label,
              rules: e.rules,
              arrivals: e.arrivalsInWindow,
              sharePct: e.shareOfWindow === null ? null : Math.round(e.shareOfWindow * 100),
              windowMinutes,
            }),
            eventId,
            e.label,
            windowMinutes,
          ],
        );
      }

      return {
        windowMinutes,
        rules: {
          sharePct: event.alert_share_pct,
          minArrivals: event.alert_min_arrivals,
          ratePerWindow: event.alert_rate_per_window,
          shareRuleActive: shareRuleOn,
        },
        arrivalsInWindow: inWindow,
        entrances,
        warning: busy.length > 0,
        suggestions,
        live: event.status === 'ongoing' || event.status === 'published',
      };
    },
  });
}
