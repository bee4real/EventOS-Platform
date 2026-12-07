// In-app link: a real <a href>, so it works with the keyboard, opens in new tabs and is
// announced correctly; plain clicks navigate without a page reload.
import { navigate } from '@/lib/router.js';

// Targets with a scheme (mailto:, tel:, https:) are left to the browser.
const isExternal = (to) => /^[a-z][a-z0-9+.-]*:/i.test(to ?? '');

export function Link({ to, onClick, ...props }) {
  const handleClick = (event) => {
    onClick?.(event);
    if (
      isExternal(to) ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={handleClick} {...props} />;
}
