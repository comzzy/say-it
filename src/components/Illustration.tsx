import React from 'react';
import heroRehearse from '../assets/sayit-hero-rehearse.png';
import speakOutLoud from '../assets/sayit-speak-outloud.png';
import clinicCard from '../assets/sayit-clinic-card.png';

export type IllustrationName = 'rehearse' | 'speak' | 'clinic';

const SOURCES: Record<IllustrationName, { src: string; alt: string; crop: string }> = {
  rehearse: {
    src: heroRehearse,
    alt: 'Flat ink illustration of a person sitting calmly at a laptop, hands on their belly, breathing steadily beside a clock and a soft breath wave.',
    crop: 'illo--crop-rehearse',
  },
  speak: {
    src: speakOutLoud,
    alt: 'Flat ink illustration of a person at a desk speaking toward a phone on a stand, with a speech bubble carrying a check mark.',
    crop: 'illo--crop-speak',
  },
  clinic: {
    src: clinicCard,
    alt: 'Flat ink illustration of a patient holding a yellow question card while talking with a clinician in an exam room.',
    crop: 'illo--crop-clinic',
  },
};

interface IllustrationProps {
  name: IllustrationName;
  className?: string;
  /** Decorative placements (next to text that already explains the scene) hide the image from screen readers. */
  decorative?: boolean;
  eager?: boolean;
}

/**
 * Flat-ink editorial illustration. The source JPGs have a pure white backdrop;
 * mix-blend-mode: multiply lets that white drop into the pastel wash behind it.
 */
export const Illustration: React.FC<IllustrationProps> = ({ name, className = '', decorative = false, eager = false }) => {
  const item = SOURCES[name];
  return (
    <span className={`illo ${item.crop} ${className}`.trim()}>
      <img
        src={item.src}
        alt={decorative ? '' : item.alt}
        aria-hidden={decorative ? true : undefined}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
      />
    </span>
  );
};
