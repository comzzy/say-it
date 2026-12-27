/**
 * Say It — plain-English SmartSpectra validation + FPS hints.
 *
 * Every ValidationCode exported by @smartspectra/node-sdk@3.5.0
 * (js/index.d.ts, "Measurement-readiness codes delivered via the
 * 'validationStatus' event") is mapped to a calm, actionable sentence the UI
 * can show. Codes 8 and 9 are not defined by the SDK; unknown codes get a
 * safe fallback so the UI never shows a bare number.
 *
 * Also maps SmartSpectraErrorCode values (e.g. kSustainedLowFrameRate = 14)
 * and evaluates camera frame-rate health for the pre-flight check.
 *
 * Pure TypeScript, no Electron imports.
 */

export type HintSeverity = 'ok' | 'warn' | 'blocking';

export interface ValidationHint {
  code: number | null;
  name: string;
  severity: HintSeverity;
  hint: string;
}

/** Mirrors ValidationCode in @smartspectra/node-sdk@3.5.0 js/index.d.ts. */
export const VALIDATION_CODES = {
  kOk: 0,
  kNoFaceFound: 1,
  kMultipleFacesFound: 2,
  kFaceNotCentered: 3,
  kFaceSizeOutOfRange: 4,
  kTooDark: 5,
  kTooBright: 6,
  kChestNotVisible: 7,
  kCameraTuning: 10,
  kFrameRateTooLow: 11,
  kExcessiveMotion: 12,
  kFaceTooClose: 13,
  kFaceTooFar: 14,
  kFaceTooHigh: 15,
  kFaceTooLow: 16,
  kFaceNotForward: 17,
} as const;

const VALIDATION_HINTS: Record<number, Omit<ValidationHint, 'code'>> = {
  0: { name: 'kOk', severity: 'ok', hint: 'Looks good. Your face and chest are in view and the signal is clear.' },
  1: { name: 'kNoFaceFound', severity: 'blocking', hint: 'No face in view yet. Sit facing the camera so your face is visible.' },
  2: { name: 'kMultipleFacesFound', severity: 'blocking', hint: 'More than one face is in view. Make sure only you are in front of the camera.' },
  3: { name: 'kFaceNotCentered', severity: 'warn', hint: 'Your face is off to one side. Move so you are in the middle of the frame.' },
  4: { name: 'kFaceSizeOutOfRange', severity: 'warn', hint: 'Your distance from the camera is off. Move a little closer or further back until your face and chest fit comfortably.' },
  5: { name: 'kTooDark', severity: 'blocking', hint: 'Lighting looks dim or backlit—face a window or lamp.' },
  6: { name: 'kTooBright', severity: 'warn', hint: 'The light is too bright. Move out of direct glare or soften the light on your face.' },
  7: { name: 'kChestNotVisible', severity: 'blocking', hint: 'Your chest is not in view. Sit back a little or tilt the camera down so your upper chest shows.' },
  10: { name: 'kCameraTuning', severity: 'warn', hint: 'The camera is adjusting to the light. Hold still for a few seconds.' },
  11: { name: 'kFrameRateTooLow', severity: 'blocking', hint: 'The camera is sending frames too slowly. Close other apps or video calls using the camera, then try again.' },
  12: { name: 'kExcessiveMotion', severity: 'warn', hint: 'Hold still for a moment so SmartSpectra can lock onto your face.' },
  13: { name: 'kFaceTooClose', severity: 'warn', hint: 'You are too close to the camera. Sit back a little so your face and chest fit in the frame.' },
  14: { name: 'kFaceTooFar', severity: 'warn', hint: 'You are too far from the camera. Move a little closer.' },
  15: { name: 'kFaceTooHigh', severity: 'warn', hint: 'Your face is too high in the frame—sit slightly lower or tilt the screen down.' },
  16: { name: 'kFaceTooLow', severity: 'warn', hint: 'Your face is too low in the frame—sit slightly higher or tilt the screen up.' },
  17: { name: 'kFaceNotForward', severity: 'warn', hint: 'Turn to face the camera straight on, with your head upright.' },
};

/** Map a SmartSpectra validationStatus code to a plain-English hint. */
export function mapValidationStatus(code: number | null | undefined): ValidationHint {
  if (code === null || code === undefined || !Number.isFinite(code)) {
    return { code: null, name: 'unknown', severity: 'warn', hint: 'Waiting for the camera signal. Make sure the camera is on and your face is in view.' };
  }
  const c = Math.trunc(code);
  const known = VALIDATION_HINTS[c];
  if (known) return { code: c, ...known };
  return { code: c, name: 'unknown', severity: 'warn', hint: 'The camera signal needs a small adjustment. Sit facing the camera in even light and hold still.' };
}

/** Every mapped validation code (for the UI legend and tests). */
export function listValidationHints(): ValidationHint[] {
  return Object.values(VALIDATION_CODES).map((c) => mapValidationStatus(c));
}

// ---------------------------------------------------------------------------
// SDK error codes -> plain English
// ---------------------------------------------------------------------------

export interface ErrorHint {
  code: number;
  name: string;
  severity: HintSeverity;
  hint: string;
}

const ERROR_HINTS: Record<number, Omit<ErrorHint, 'code'>> = {
  0: { name: 'kOk', severity: 'ok', hint: 'No problem reported.' },
  1: { name: 'kInvalidState', severity: 'warn', hint: 'The camera session was not in the right state. Stop it and start again.' },
  2: { name: 'kAuthenticationFailed', severity: 'blocking', hint: 'Presage did not accept the API key. Check that it is an active Physiology API key, or use Replay Mode without a key.' },
  3: { name: 'kConfigurationFailed', severity: 'blocking', hint: 'SmartSpectra could not start with these settings. Restart the app and try again.' },
  4: { name: 'kCreditExhausted', severity: 'blocking', hint: 'This API key has used up its SmartSpectra credits. Use Replay Mode or add a key with credits.' },
  5: { name: 'kNetworkError', severity: 'blocking', hint: 'Could not reach Presage to check the API key. Check your internet connection, or use Replay Mode.' },
  6: { name: 'kServerError', severity: 'blocking', hint: 'Presage had a server problem. Try again in a moment, or use Replay Mode.' },
  7: { name: 'kInputUnavailable', severity: 'blocking', hint: 'The camera input is not available. Check camera permission and try again.' },
  8: { name: 'kProcessingFailed', severity: 'blocking', hint: 'SmartSpectra stopped processing. Restart the camera session.' },
  9: { name: 'kFrameConversionFailed', severity: 'warn', hint: 'A camera frame could not be read. If this keeps happening, restart the camera session.' },
  10: { name: 'kNonMonotonicTimestamp', severity: 'warn', hint: 'Camera frames arrived out of order. Restart the camera session if readings stop.' },
  11: { name: 'kTimestampGap', severity: 'warn', hint: 'There was a gap in camera frames. Keep the window in front and avoid heavy background apps.' },
  13: { name: 'kMetricNotAuthorized', severity: 'blocking', hint: 'This API key is not allowed to use one of the requested signals. Check the key in your Presage portal.' },
  14: { name: 'kSustainedLowFrameRate', severity: 'blocking', hint: 'The frame rate stayed too low, so SmartSpectra ended the session. Close other apps using the camera or the processor, then start again.' },
};

/**
 * Plain-English rewrite of an SDK error for the renderer banner.
 * Network/authorization timeouts are logged by the native SDK with messages
 * such as "Connection timed out after 3002 milliseconds" or
 * "Metrics authorization failed"; users should see what to do instead.
 */
export const PRESAGE_TIMEOUT_MESSAGE =
  'Presage authorization timed out — check your internet connection and click Start again.';

export function describeSdkError(code: number | null | undefined, message: string | null | undefined): string {
  const msg = (message ?? '').trim();
  const lower = msg.toLowerCase();
  const timedOut =
    /timed?\s*out|timeout|operation_timedout|deadline exceeded|could not resolve|connection (refused|failure|reset)/.test(lower);
  if (timedOut || code === 5) {
    if (timedOut) return PRESAGE_TIMEOUT_MESSAGE;
    return 'Could not reach Presage to authorize your API key — check your internet connection and click Start again.';
  }
  if (/metrics authorization failed|authorization failed|authentication failed|graph cannot proceed without authorization/.test(lower)) {
    return 'Presage could not authorize this session — check your internet connection and API key, then click Start again.';
  }
  if (code === 2 || code === 13) {
    const hint = mapSdkError(code);
    if (hint) return hint.hint;
  }
  return msg || 'SmartSpectra reported a problem. Click Start again.';
}

/** True when a native SDK log line reports an authorization/network failure. */
export function sdkLogIndicatesAuthFailure(line: string): boolean {
  const lower = line.toLowerCase();
  return (
    lower.includes('metrics authorization failed') ||
    lower.includes('operation_timedout') ||
    /connection timed out after/.test(lower) ||
    lower.includes('authentication failed')
  );
}

export function mapSdkError(code: number | null | undefined): ErrorHint | null {
  if (code === null || code === undefined || !Number.isFinite(code)) return null;
  const c = Math.trunc(code);
  const known = ERROR_HINTS[c];
  if (known) return { code: c, ...known };
  return { code: c, name: 'unknown', severity: 'warn', hint: 'SmartSpectra reported a problem. Restart the camera session and try again.' };
}

// ---------------------------------------------------------------------------
// FPS health (pre-flight camera check)
// ---------------------------------------------------------------------------

export type FpsHealthLevel = 'ok' | 'warn' | 'blocking' | 'unknown';

export interface FpsHealth {
  fps: number | null;
  level: FpsHealthLevel;
  ok: boolean;
  hint: string;
  thresholds: { warnBelow: number; blockingBelow: number };
}

export const FPS_WARN_BELOW = 20;
export const FPS_BLOCKING_BELOW = 15;

/**
 * Flag low camera frame rate: < 20 fps is a warning, < 15 fps is blocking
 * (risk of the SDK ending the session with kSustainedLowFrameRate).
 * null / non-finite / <= 0 means no frames measured yet.
 */
export function evaluateFpsHealth(fps: number | null | undefined): FpsHealth {
  const thresholds = { warnBelow: FPS_WARN_BELOW, blockingBelow: FPS_BLOCKING_BELOW };
  if (fps === null || fps === undefined || !Number.isFinite(fps) || fps <= 0) {
    return { fps: null, level: 'unknown', ok: false, hint: 'Measuring camera frame rate. Keep the camera on for a few seconds.', thresholds };
  }
  const f = Math.round(fps * 10) / 10;
  if (f < FPS_BLOCKING_BELOW) {
    return { fps: f, level: 'blocking', ok: false, hint: `Camera is running at ${f} fps, which is too slow for reliable readings. Close other apps or video calls using the camera, then try again.`, thresholds };
  }
  if (f < FPS_WARN_BELOW) {
    return { fps: f, level: 'warn', ok: false, hint: `Camera is running at ${f} fps, a little slow. Close other heavy apps so it can reach 20 fps or more.`, thresholds };
  }
  return { fps: f, level: 'ok', ok: true, hint: `Camera frame rate is healthy at ${f} fps.`, thresholds };
}

export interface PreflightCheck {
  ready: boolean;
  validation: ValidationHint;
  fps: FpsHealth;
  hints: string[];
}

/** Combine the latest validation code and measured FPS into one pre-flight result. */
export function evaluatePreflight(code: number | null | undefined, fps: number | null | undefined): PreflightCheck {
  const validation = mapValidationStatus(code);
  const fpsHealth = evaluateFpsHealth(fps);
  const hints: string[] = [];
  if (validation.severity !== 'ok') hints.push(validation.hint);
  if (fpsHealth.level === 'warn' || fpsHealth.level === 'blocking') hints.push(fpsHealth.hint);
  const ready = validation.severity === 'ok' && fpsHealth.level === 'ok';
  if (ready) hints.push(validation.hint);
  return { ready, validation, fps: fpsHealth, hints };
}
