// Dark / light / system theme preference (DS-01). Dark is the default.
import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn.js';
import { getThemePreference, setThemePreference, watchSystemTheme } from '@/lib/theme.js';

const OPTIONS = [
  { value: 'dark', label: 'Dark theme', Icon: Moon },
  { value: 'light', label: 'Light theme', Icon: Sun },
  { value: 'system', label: 'Match system theme', Icon: Monitor },
];

export function ThemeSwitcher({ className }) {
  const [preference, setPreference] = useState(getThemePreference);
  useEffect(() => watchSystemTheme(getThemePreference), []);

  return (
    <div
      role="group"
      aria-label="Colour theme"
      className={cn('inline-flex rounded-xl border border-border bg-card p-1', className)}
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const selected = preference === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            aria-label={label}
            title={label}
            onClick={() => {
              setThemePreference(value);
              setPreference(value);
            }}
            className={cn(
              'grid size-8 place-items-center rounded-lg transition-colors',
              selected
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-elevated hover:text-foreground',
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
