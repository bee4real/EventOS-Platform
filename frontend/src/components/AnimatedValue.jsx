// FB-26 number transitions. Shows a value such as "1,240", "KES 3,500" or "64%". When the
// number in it changes (for example a live dashboard refresh), it counts from the old number to
// the new one in about half a second, keeping the same prefix, suffix and grouping. The first
// render always shows the final value (no count-up on load), reduced-motion users never see
// the animation, and assistive technology always reads the final value, never the frames.
import { animate, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

const NUMBER = /-?\d[\d,]*(?:\.\d+)?/;

function split(text) {
  const match = NUMBER.exec(text);
  if (!match) return null;
  const raw = match[0];
  const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
  return {
    prefix: text.slice(0, match.index),
    suffix: text.slice(match.index + raw.length),
    value: Number(raw.replace(/,/g, '')),
    decimals,
  };
}

const format = (n, decimals) =>
  n.toLocaleString('en-KE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

export function AnimatedValue({ value }) {
  const text = String(value);
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(text);
  const previous = useRef(text);

  useEffect(() => {
    const before = split(previous.current);
    const after = split(text);
    previous.current = text;
    if (
      reduce ||
      !before ||
      !after ||
      before.value === after.value ||
      before.prefix !== after.prefix ||
      before.suffix !== after.suffix
    ) {
      setShown(text);
      return undefined;
    }
    const controls = animate(before.value, after.value, {
      duration: 0.55,
      ease: [0.2, 0.8, 0.2, 1],
      onUpdate: (n) => setShown(`${after.prefix}${format(n, after.decimals)}${after.suffix}`),
      onComplete: () => setShown(text),
    });
    return () => controls.stop();
  }, [text, reduce]);

  if (shown === text) return text;
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
