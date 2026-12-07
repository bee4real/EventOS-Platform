// Analytics charts (Stage 12; ARC-13 Recharts 3.10.1, pinned). Loaded lazily, so Recharts is
// downloaded only on the analytics pages.
//
// Accessibility (DEF-07): each chart is one image with a text summary (role="img"); the full
// figures are in the data table shown with it, so nothing is available only in the chart.
// Charts use one series colour, accent-strong (chart-safe in both themes, DS-03a), with
// direct value labels where they fit, so colour never carries meaning on its own.
// Animation (FB-26): bars grow once when a chart first appears; live refreshes every few
// seconds are never animated, and reduced-motion users see no animation at all.
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { formatInterval } from './format.js';
import { formatTime } from '@/lib/datetime.js';
import { formatCount } from '@/lib/money.js';

const BAR = 'var(--color-accent-strong)';
const TICK = { fill: 'var(--color-muted-foreground)', fontSize: 12 };
const GRID = 'var(--color-border)';

function TooltipCard({ active, payload }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground shadow-lg">
      <p className="font-semibold">{payload[0].payload.label}</p>
      <p className="text-muted-foreground">
        {formatCount(payload[0].value)} {payload[0].value === 1 ? 'check-in' : 'check-ins'}
      </p>
    </div>
  );
}

function ChartFrame({ summary, height, children }) {
  return (
    <div role="img" aria-label={summary} className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

// Check-ins per interval over time.
// True only for the first ~0.8 s after the chart mounts (and never with reduced motion), so
// the bars grow once and later data refreshes redraw instantly.
function useFirstDrawAnimation() {
  const reduce = useReducedMotion();
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 800);
    return () => clearTimeout(timer);
  }, []);
  return first && !reduce;
}

export function ArrivalsChart({ series, peak }) {
  const animateOnce = useFirstDrawAnimation();
  const data = series.map((point) => ({
    label: formatInterval(point),
    tick: formatTime(point.start),
    count: point.count,
  }));
  const summary = peak
    ? `Bar chart of check-ins per interval. Busiest: ${formatInterval(peak)}, with ${formatCount(peak.count)}. Full figures are in the table below.`
    : 'Bar chart of check-ins per interval. Full figures are in the table below.';
  return (
    <ChartFrame summary={summary} height={260}>
      <BarChart
        data={data}
        margin={{ top: 20, right: 8, bottom: 0, left: -16 }}
        accessibilityLayer={false}
      >
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis
          dataKey="tick"
          tick={TICK}
          tickLine={false}
          axisLine={{ stroke: 'var(--color-muted-foreground)' }}
          interval="preserveStartEnd"
          minTickGap={24}
        />
        <YAxis allowDecimals={false} tick={TICK} tickLine={false} axisLine={false} width={48} />
        <Tooltip content={<TooltipCard />} cursor={{ fill: 'var(--color-elevated)' }} />
        <Bar
          dataKey="count"
          fill={BAR}
          radius={[6, 6, 0, 0]}
          isAnimationActive={animateOnce}
          animationDuration={600}
        >
          {data.length <= 24 && (
            <LabelList
              dataKey="count"
              position="top"
              fill="var(--color-foreground)"
              fontSize={12}
              formatter={(value) => (value > 0 ? formatCount(value) : '')}
            />
          )}
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}

// Total check-ins through each entrance (AN-03), as horizontal bars labelled with their values.
export function EntranceChart({ entrances }) {
  const animateOnce = useFirstDrawAnimation();
  const data = entrances.map((e) => ({ label: e.label, count: e.total }));
  const summary = `Bar chart of check-ins by entrance: ${entrances
    .map((e) => `${e.label}, ${formatCount(e.total)}`)
    .join('; ')}.`;
  return (
    <ChartFrame summary={summary} height={Math.max(120, data.length * 48 + 24)}>
      <BarChart
        data={data}
        layout="vertical"
        margin={{ top: 0, right: 40, bottom: 0, left: 0 }}
        accessibilityLayer={false}
      >
        <XAxis type="number" hide allowDecimals={false} />
        <YAxis
          type="category"
          dataKey="label"
          tick={{ ...TICK, fill: 'var(--color-foreground)' }}
          tickLine={false}
          axisLine={false}
          width={110}
        />
        <Bar
          dataKey="count"
          fill={BAR}
          radius={[0, 6, 6, 0]}
          barSize={24}
          isAnimationActive={animateOnce}
          animationDuration={600}
        >
          <LabelList
            dataKey="count"
            position="right"
            fill="var(--color-foreground)"
            fontSize={12}
            formatter={(value) => formatCount(value)}
          />
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}
