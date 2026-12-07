// Class-name helper used by the shadcn/ui-style components: merges conditional classes and
// resolves conflicting Tailwind utilities (the last one wins).
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...inputs) => twMerge(clsx(inputs));
