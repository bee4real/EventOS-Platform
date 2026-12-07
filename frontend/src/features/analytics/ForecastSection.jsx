// Stage 13: expected attendance and forecast vs actual on an event's analytics page (AN-01,
// AN-04, AN-05, D1, D2). Forecasts are always labelled as estimates, with the model type,
// training event count and training-data source; a range only when one can be calculated.
// Nothing here is polled, and the rest of the page never depends on it (Python may be down).
import { Sparkles } from 'lucide-react';
import { formatPercent } from './format.js';
import { Section } from './parts.jsx';
import { useForecast } from './queries.js';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { FORECAST } from '@/content/copy.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';
import { formatCount } from '@/lib/money.js';

const when = (iso) => `${formatShortDate(iso)}, ${formatTime(iso)}`;

function EstimateBadge() {
  return (
    <span className="inline-flex h-7 w-fit items-center gap-1.5 rounded-full border border-dashed border-muted-foreground px-2.5 text-xs font-bold tracking-wide text-muted-foreground uppercase">
      <Sparkles className="size-3.5" aria-hidden="true" />
      {FORECAST.estimate}
    </span>
  );
}

function Explanation({ forecast }) {
  const { explanation } = forecast;
  if (!explanation) return null;
  if (explanation.kind === 'historical_rate') {
    return (
      <p className="text-sm text-muted-foreground">
        Your {formatCount(explanation.events)} completed events averaged{' '}
        {formatPercent(explanation.historicalRate)} turnout.
      </p>
    );
  }
  const effects = explanation.effects.filter((e) => Math.abs(e.effect) >= 0.005).slice(0, 3);
  if (effects.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-semibold">What moves this estimate most</p>
      <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
        {effects.map((e) => (
          <li key={e.input}>
            {e.label}: {e.effect > 0 ? 'raises' : 'lowers'} the expected turnout by{' '}
            {(Math.abs(e.effect) * 100).toFixed(1)} points
          </li>
        ))}
      </ul>
    </div>
  );
}

function Forecast({ data, synthetic }) {
  const { forecast } = data;
  const { training, inputs } = forecast;
  const excluded = Object.entries(training.excluded ?? {});
  const fallback = forecast.method === 'synthetic_prior';
  return (
    <div className="flex flex-col gap-5">
      {fallback && (
        <Notice title={FORECAST.fallbackLabel}>{FORECAST.fallbackDetail}</Notice>
      )}
      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">Expected to attend</dt>
          <dd className="flex flex-col gap-1">
            <span className="text-3xl font-extrabold tabular-nums">
              About {formatCount(forecast.expectedAttendance)}
            </span>
            <span className="text-sm text-muted-foreground">
              of {formatCount(inputs.validTickets)} tickets issued so far
              {forecast.expectedNoShowRate !== null &&
                ` · about ${formatPercent(forecast.expectedNoShowRate)} may not come`}
            </span>
          </dd>
        </div>
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">How sure we are</dt>
          <dd className="text-sm">
            {forecast.range
              ? FORECAST.rangeLabel(formatCount(forecast.range.low), formatCount(forecast.range.high))
              : synthetic
                ? FORECAST.noRangeSynthetic
                : FORECAST.noRange}
          </dd>
        </div>
      </dl>
      {forecast.warnings.includes('no_tickets_yet') && (
        <p className="text-sm text-muted-foreground">{FORECAST.noTicketsYet}</p>
      )}
      <p className="text-sm">
        <span className="font-semibold">Model:</span> {FORECAST.methods[forecast.method]}, trained on{' '}
        {FORECAST.sources[training.source](formatCount(training.events))}.
        {excluded.length > 0 &&
          ` Not used: ${excluded
            .map(([reason, n]) => `${formatCount(n)} (${FORECAST.excluded[reason]})`)
            .join(', ')}.`}
      </p>
      <Explanation forecast={forecast} />
      {data.frozen && <p className="text-sm text-muted-foreground">{FORECAST.frozen}</p>}
      {data.generation === 'throttled' && (
        <p className="text-sm text-muted-foreground">{FORECAST.throttled}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {FORECAST.disclaimer} Made <time dateTime={forecast.generatedAt}>{when(forecast.generatedAt)}</time>{' '}
        · {forecast.modelVersion}
      </p>
      <details className="text-sm print:hidden">
        <summary className="cursor-pointer rounded font-semibold">How this is calculated</summary>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
          {FORECAST.howCalculated.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function Comparison({ comparison }) {
  const { forecast, actual } = comparison;
  const signed = comparison.error > 0 ? `+${comparison.error}` : String(comparison.error);
  const rows = [
    ['Forecast', `About ${formatCount(forecast.expectedAttendance)}`],
    ['Actually checked in', formatCount(actual.checkedIn)],
    ['Difference (forecast − actual)', signed],
    [
      'Error',
      comparison.percentageError === null ? '—' : `${formatPercent(comparison.percentageError)} of actual`,
    ],
    [
      'Inside the 80% range',
      comparison.withinRange === null ? 'No range was available' : comparison.withinRange ? 'Yes' : 'No',
    ],
    ['Tickets issued after the forecast', formatCount(comparison.ticketsIssuedAfterForecast)],
  ];
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-base font-bold">{FORECAST.comparisonTitle}</h3>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 border-b border-border py-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        Compared with the forecast made {when(comparison.forecastGeneratedAt)} (
        {FORECAST.methods[forecast.method]}, {forecast.modelVersion}).
      </p>
    </div>
  );
}

export function ForecastSection({ event }) {
  const query = useForecast(event.id, event.status);
  let body;
  if (event.status === 'draft') {
    body = <p className="text-sm text-muted-foreground">{FORECAST.notPublished}</p>;
  } else if (query.isPending) {
    body = <Skeleton className="h-28 rounded-2xl" />;
  } else if (query.isError) {
    body = <Notice title={FORECAST.unavailable} />;
  } else {
    const data = query.data;
    body = (
      <>
        {data.forecast ? (
          <Forecast data={data} synthetic={Boolean(event.isSynthetic)} />
        ) : event.status === 'completed' ? null : (
          <p className="text-sm text-muted-foreground">
            {data.frozen ? FORECAST.noForecastBeforeStart : FORECAST.unavailable}
          </p>
        )}
        {event.status === 'completed' &&
          (data.comparison ? (
            <Comparison comparison={data.comparison} />
          ) : (
            <p className="text-sm text-muted-foreground">{FORECAST.noForecastBeforeStart}</p>
          ))}
      </>
    );
  }
  return (
    <Section id="forecast-heading" title={FORECAST.title} action={<EstimateBadge />}>
      {body}
    </Section>
  );
}
