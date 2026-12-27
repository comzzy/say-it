import React, { useEffect, useRef, useState } from 'react';

interface UseRevealOptions {
  threshold?: number;
  rootMargin?: string;
  once?: boolean;
}

export function useRevealOnScroll<T extends HTMLElement = HTMLDivElement>(
  options: UseRevealOptions = {},
): [React.RefObject<T | null>, boolean] {
  const { threshold = 0.12, rootMargin = '0px 0px -24px 0px', once = true } = options;
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState(() => {
    if (typeof window === 'undefined') return true;
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  });

  useEffect(() => {
    if (visible && once) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            if (once) observer.unobserve(entry.target);
          } else if (!once) {
            setVisible(false);
          }
        }
      },
      { threshold, rootMargin },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [threshold, rootMargin, once, visible]);

  return [ref, visible];
}

interface RevealProps {
  children: React.ReactNode;
  delayMs?: number;
  className?: string;
  as?: 'div' | 'section' | 'article' | 'li';
}

export const Reveal: React.FC<RevealProps> = ({
  children,
  delayMs = 0,
  className = '',
  as = 'div',
}) => {
  const [ref, visible] = useRevealOnScroll<HTMLElement>();

  return React.createElement(
    as,
    {
      ref,
      className: `reveal-on-scroll${visible ? ' is-visible' : ''} ${className}`.trim(),
      style: delayMs > 0 ? { ['--reveal-delay' as string]: `${delayMs}ms` } : undefined,
    },
    children,
  );
};
