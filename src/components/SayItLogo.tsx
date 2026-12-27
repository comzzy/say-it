import React from 'react';

interface SayItLogoProps {
  size?: number;
  className?: string;
  /** Accessible name. Omit when the logo sits next to the "SAY IT" wordmark. */
  title?: string;
}

/**
 * Say It logo mark: a speech bubble holding one calm breathing wave.
 * Flat-ink editorial style — 1.6px #14181F stroke, butter-yellow bubble,
 * sage-mint wave band. Drawn on a 40×40 grid so it stays crisp at 20px and 40px.
 */
export const SayItLogo: React.FC<SayItLogoProps> = ({ size = 28, className, title }) => (
  <svg
    className={className ? `sayit-logo ${className}` : 'sayit-logo'}
    width={size}
    height={size}
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    role={title ? 'img' : undefined}
    aria-label={title}
    aria-hidden={title ? undefined : true}
    focusable="false"
  >
    {title ? <title>{title}</title> : null}
    {/* Speech bubble with tail */}
    <path
      d="M11.5 4.8h17A7.7 7.7 0 0 1 36.2 12.5v8.6a7.7 7.7 0 0 1-7.7 7.7h-9.1l-7.6 6.6v-6.6h-.3a7.7 7.7 0 0 1-7.7-7.7v-8.6A7.7 7.7 0 0 1 11.5 4.8Z"
      fill="#FFF3B8"
      stroke="#14181F"
      strokeWidth="1.6"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
    />
    {/* Sage-mint breath band under the wave */}
    <path
      d="M9.6 17.2c2.6-5.4 5.4-5.4 8 0s5.4 5.4 8 0 4.2-5 5.4-3.2"
      stroke="#D7EFE6"
      strokeWidth="5"
      strokeLinecap="round"
      fill="none"
    />
    {/* Single-stroke breathing sine wave */}
    <path
      d="M9.6 17.2c2.6-5.4 5.4-5.4 8 0s5.4 5.4 8 0 4.2-5 5.4-3.2"
      stroke="#14181F"
      strokeWidth="1.6"
      strokeLinecap="round"
      fill="none"
      vectorEffect="non-scaling-stroke"
    />
    {/* Calm breath dot where the wave begins */}
    <circle cx="9.6" cy="17.2" r="1.9" fill="#9FD8C2" stroke="#14181F" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
  </svg>
);
