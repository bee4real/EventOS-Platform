// FB-26 number transitions: the final value is shown at once on first render and always
// available to assistive technology; changes count up and settle on the exact new value.
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnimatedValue } from './AnimatedValue.jsx';

describe('AnimatedValue', () => {
  it('shows the final value immediately on first render', () => {
    render(<AnimatedValue value="KES 3,500" />);
    expect(screen.getByText('KES 3,500')).toBeInTheDocument();
  });

  it('settles on the new value after a change, keeping prefix and grouping', async () => {
    const { rerender, container } = render(<AnimatedValue value="1,000" />);
    rerender(<AnimatedValue value="1,240" />);
    // While counting, the exact new value is already there for screen readers.
    expect(container.textContent).toContain('1,240');
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)));
    expect(container.textContent).toBe('1,240');
  });

  it('changes non-numeric or reshaped values instantly', () => {
    const { rerender, container } = render(<AnimatedValue value="—" />);
    rerender(<AnimatedValue value="45%" />);
    expect(container.textContent).toBe('45%');
  });
});
