import React, { useState } from 'react';

/**
 * Private Preview shield.
 *
 * Kane is camera-shy: the on-screen camera tile is covered by an opaque
 * flat-ink pastel card by default, so face, clothes and room never appear in
 * a screen recording. The <video> element stays mounted and playing
 * underneath (opacity 0, never display:none). Frame capture for SmartSpectra
 * is done by useCameraStream from its own detached <video>, so the shield
 * never changes the frames sent to the SDK.
 */

export function usePrivatePreview(): [boolean, (next: boolean) => void] {
  // Default ON so the preview is hidden immediately on launch.
  const [privatePreview, setPrivatePreview] = useState(true);
  return [privatePreview, setPrivatePreview];
}

interface PrivateCameraTileProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  privatePreview: boolean;
  onChangePrivatePreview: (next: boolean) => void;
}

export const PrivateCameraTile: React.FC<PrivateCameraTileProps> = ({
  videoRef,
  privatePreview,
  onChangePrivatePreview,
}) => (
  <>
    <video
      ref={videoRef}
      className={`camera-video${privatePreview ? ' camera-video--shielded' : ''}`}
      muted
      playsInline
      aria-hidden={privatePreview ? true : undefined}
    />
    {privatePreview ? (
      <div className="private-shield" role="status" aria-live="polite">
        <span className="private-shield__status">
          <span className="private-shield__dot" aria-hidden="true" />
          <span className="private-shield__title">Camera Active</span>
        </span>
        <span className="private-shield__caption">Private shield on · live signals only</span>
        <button
          type="button"
          className="private-shield__toggle"
          onClick={() => onChangePrivatePreview(false)}
          aria-pressed={true}
        >
          Show preview
        </button>
      </div>
    ) : (
      <button
        type="button"
        className="private-shield__toggle private-shield__toggle--floating"
        onClick={() => onChangePrivatePreview(true)}
        aria-pressed={false}
      >
        Hide preview
      </button>
    )}
  </>
);
