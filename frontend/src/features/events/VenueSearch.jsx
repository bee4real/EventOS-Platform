// FB-03: find a real venue with OpenStreetMap data, or type it manually. The search runs only
// when the organiser asks (button or Enter) — the Nominatim usage policy forbids per-keystroke
// searching — and results are attributed to OpenStreetMap contributors.
import { Check, MapPin, MapPinned, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';

export function VenueSearch({ query, details, onPick, onClear }) {
  const [results, setResults] = useState(null);
  const [state, setState] = useState({ busy: false, error: null });

  const search = async () => {
    const q = query.trim();
    if (q.length < 3) {
      setState({ busy: false, error: { code: 'short' } });
      return;
    }
    setState({ busy: true, error: null });
    try {
      const data = await api(`/organiser/venues/search?q=${encodeURIComponent(q)}`);
      setResults(data.results);
      setState({ busy: false, error: null });
    } catch (error) {
      setResults(null);
      setState({ busy: false, error });
    }
  };

  if (details) {
    return (
      <div className="flex items-start justify-between gap-3 rounded-xl bg-elevated p-3 text-sm">
        <p className="flex items-start gap-2">
          <MapPinned className="mt-0.5 size-4 shrink-0 text-accent-strong" aria-hidden="true" />
          <span>
            <span className="font-semibold">Location from OpenStreetMap</span>
            <span className="block text-muted-foreground">{details.address}</span>
          </span>
        </p>
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X aria-hidden="true" />
          Clear
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={search} loading={state.busy}>
          {!state.busy && <Search aria-hidden="true" />}
          Find this venue on the map
        </Button>
        <span className="text-xs text-muted-foreground">Or just type the venue name.</span>
      </div>
      {state.error && (
        <Notice tone="error">
          {state.error.code === 'short'
            ? 'Type at least 3 characters of the venue name first.'
            : errorMessage(state.error)}
        </Notice>
      )}
      {results && (
        <div className="flex flex-col gap-2" aria-live="polite">
          {results.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No matches. Check the spelling or keep the name you typed.
            </p>
          ) : (
            <ul
              className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-xl border border-border p-1"
              aria-label="Venue results"
            >
              {results.map((r) => (
                <li key={r.osmRef}>
                  <button
                    type="button"
                    onClick={() => {
                      onPick(r);
                      setResults(null);
                    }}
                    className="flex w-full items-start gap-2 rounded-lg p-2 text-left text-sm transition-colors hover:bg-elevated"
                  >
                    <MapPin
                      className="mt-0.5 size-4 shrink-0 text-accent-strong"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold">{r.name}</span>
                      <span className="block truncate text-muted-foreground">{r.address}</span>
                    </span>
                    <Check className="ml-auto size-4 shrink-0 opacity-0" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">
            Search data ©{' '}
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              OpenStreetMap contributors
            </a>
          </p>
        </div>
      )}
    </div>
  );
}
