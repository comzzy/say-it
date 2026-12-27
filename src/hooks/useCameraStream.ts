import { useCallback, useEffect, useRef, useState } from 'react';
import type { SayItApi } from '../lib/sayItClient';

export type CameraState = 'off' | 'starting' | 'on' | 'error';

export interface CameraStreamController {
  state: CameraState;
  fps: number;
  error: string | null;
  stream: MediaStream | null;
  start: () => Promise<boolean>;
  stop: () => void;
  clearError: () => void;
}

const TARGET_FPS = 30;
const FRAME_INTERVAL_MS = Math.round(1000 / TARGET_FPS);
const MAX_WIDTH = 480;

function describeCameraError(err: unknown): string {
  if (typeof window !== 'undefined' && !window.isSecureContext && window.location.protocol === 'http:') {
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return 'Mobile browsers require HTTPS for webcam access. Restart the web server with SAYIT_HTTPS=1 npm run start:web and open the https:// link, or try 1-Click Judge Replay Mode.';
    }
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return 'Camera API is unavailable in this browser context. Use HTTPS on phones (SAYIT_HTTPS=1) or run the desktop Electron app.';
  }
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Camera permission was denied. Allow camera access in your browser or macOS System Settings and try again.';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No webcam was detected on this device. You can still test everything right now using 1-Click Judge Replay Mode.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Your camera is currently busy in another app. Close the other camera app and try again.';
    }
  }
  return err instanceof Error ? err.message : 'Unable to start camera.';
}

export function useCameraStream(client: SayItApi): CameraStreamController {
  const [state, setState] = useState<CameraState>('off');
  const [fps, setFps] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const sendingRef = useRef<boolean>(false);
  const activeRef = useRef<boolean>(false);
  const fpsTimestampsRef = useRef<number[]>([]);

  const stop = useCallback(() => {
    activeRef.current = false;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
      videoRef.current = null;
    }
    sendingRef.current = false;
    fpsTimestampsRef.current = [];
    setStream(null);
    setFps(0);
    setState('off');
  }, []);

  const start = useCallback(async (): Promise<boolean> => {
    if (activeRef.current && streamRef.current) {
      return true;
    }
    stop();
    setError(null);
    setState('starting');

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('mediaDevices unavailable');
      }

      const media = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, min: 15 },
          facingMode: 'user',
        },
        audio: false,
      });

      const video = document.createElement('video');
      video.srcObject = media;
      video.muted = true;
      video.playsInline = true;
      await video.play();

      const canvas = document.createElement('canvas');
      streamRef.current = media;
      videoRef.current = video;
      canvasRef.current = canvas;
      activeRef.current = true;
      fpsTimestampsRef.current = [];

      setStream(media);
      setState('on');

      timerRef.current = window.setInterval(() => {
        if (!activeRef.current || sendingRef.current) return;
        const v = videoRef.current;
        const c = canvasRef.current;
        if (!v || !c || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) return;

        const scale = v.videoWidth > MAX_WIDTH ? MAX_WIDTH / v.videoWidth : 1;
        const width = Math.max(160, Math.round((v.videoWidth * scale) / 2) * 2);
        const height = Math.max(120, Math.round((v.videoHeight * scale) / 2) * 2);

        if (c.width !== width || c.height !== height) {
          c.width = width;
          c.height = height;
        }
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(v, 0, 0, width, height);
        const img = ctx.getImageData(0, 0, width, height);
        const data = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);

        sendingRef.current = true;
        client
          .sendFrame({ data, width, height, stride: width * 4, pixelFormat: 2 })
          .then((res) => {
            if (res.accepted) {
              const now = performance.now();
              const stamps = fpsTimestampsRef.current;
              stamps.push(now);
              while (stamps.length > 0 && now - stamps[0] > 1500) {
                stamps.shift();
              }
              if (stamps.length >= 2) {
                const spanSec = (stamps[stamps.length - 1] - stamps[0]) / 1000;
                setFps(spanSec > 0 ? Math.round(((stamps.length - 1) / spanSec) * 10) / 10 : 0);
              }
            }
          })
          .catch(() => {
            // Transient frame errors are reported via status/error channel
          })
          .finally(() => {
            sendingRef.current = false;
          });
      }, FRAME_INTERVAL_MS);

      return true;
    } catch (err) {
      stop();
      setError(describeCameraError(err));
      setState('error');
      return false;
    }
  }, [client, stop]);

  useEffect(() => {
    return () => stop();
  }, [stop]);

  const clearError = useCallback(() => setError(null), []);

  return { state, fps, error, stream, start, stop, clearError };
}
