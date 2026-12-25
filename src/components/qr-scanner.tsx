'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { Camera, CheckCircle, RotateCcw, X } from 'lucide-react';
import { playScanSound, primeScanAudio } from '@/lib/scan-audio';
import type { ScanSound } from '@/lib/scan-audio';
import { createScanDedupe } from '@/lib/scan-dedupe';
import type { ScanDedupe } from '@/lib/scan-dedupe';

export type ScanOutcome = { status: 'ok' | 'warn' | 'error'; message?: string };

interface QRScannerProps {
  onScan: (text: string) => void | ScanOutcome;
  onClose: () => void;
  /** "mobile" uses the dark full-screen layout of the mobile/LINE redesign. Scanning behaviour is identical. */
  variant?: 'default' | 'mobile';
  /** Heading shown in the mobile layout, e.g. "รับเข้าคลังหลัก". */
  title?: string;
  /** Opt-in continuous scanning mode. */
  continuous?: boolean;
  /** Extra content rendered under the camera (e.g. a recent-items strip). Not part of the camera effect deps. */
  footer?: ReactNode;
  /** Label for the large done button, e.g. "เสร็จ (3 รายการ · 5 หน่วย)". */
  doneLabel?: string;
  /** Continuous mode only: close automatically after this many ms without an accepted scan. 0 disables it. */
  idleTimeoutMs?: number;
}

type CameraDevice = Awaited<ReturnType<typeof Html5Qrcode.getCameras>>[number];
type FlashState = { status: ScanSound; message?: string };

const scannerId = 'qr-reader';
/** Shown once when the same barcode is still being read after a counted scan (same-lot bottles share one code). */
export const DUPLICATE_SCAN_HINT = 'รหัสเดิม ยังไม่นับเพิ่ม — ยกขวดออกจากกล้องสักครู่แล้วสแกนขวดถัดไป หรือกด +1 ในรายการ';
const savedCameraKey = 'labstock.preferredCameraId';

function getPreferredCamera(cameras: CameraDevice[]) {
  const savedCameraId = typeof window !== 'undefined' ? localStorage.getItem(savedCameraKey) : null;
  const savedCamera = cameras.find((camera) => camera.id === savedCameraId);
  if (savedCamera && !/macro/i.test(savedCamera.label || '')) return savedCamera;

  const backCamera = cameras.find((camera) => (
    /(back|rear|environment)/i.test(camera.label || '') && !/macro/i.test(camera.label || '')
  ));
  if (backCamera) return backCamera;

  const macroCamera = cameras.find((camera) => /macro/i.test(camera.label || ''));
  if (macroCamera) return macroCamera;

  return cameras[cameras.length - 1];
}

function getScannerConfig(continuous: boolean) {
  return {
    fps: 15,
    qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
      // Continuous mode: one wide, tall box that fits both QR codes and 1D barcodes.
      // The library draws this frame itself, so what the user sees is what gets decoded.
      if (continuous) {
        return {
          width: Math.floor(viewfinderWidth * 0.92),
          height: Math.floor(viewfinderHeight * 0.7),
        };
      }
      const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
      const boxSize = Math.floor(minEdge * 0.8);
      return { width: boxSize, height: boxSize };
    },
    aspectRatio: 1.0,
    disableFlip: true,
    formatsToSupport: [
      Html5QrcodeSupportedFormats.QR_CODE,
      Html5QrcodeSupportedFormats.CODE_128,
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.DATA_MATRIX,
    ],
  };
}

async function enableContinuousFocus(scanner: Html5Qrcode) {
  try {
    const capabilities = scanner.getRunningTrackCapabilities() as MediaTrackCapabilities & {
      focusMode?: string[];
    };

    if (!capabilities.focusMode?.includes('continuous')) return;

    await scanner.applyVideoConstraints({
      advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
    });
  } catch (error) {
    // Some mobile browsers do not expose focus controls. Scanning still works with their default focus mode.
    console.info('Continuous camera focus is not available on this device', error);
  }
}

export default function QRScanner({
  onScan,
  onClose,
  variant = 'default',
  title,
  continuous = false,
  footer,
  doneLabel = 'เสร็จ',
  idleTimeoutMs = 90000,
}: QRScannerProps) {
  const [isScannerStarted, setIsScannerStarted] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [cameraLookupDone, setCameraLookupDone] = useState(false);
  const [flash, setFlash] = useState<FlashState | null>(null);
  // Continuous mode: the last outcome's text stays on screen until the next outcome replaces it.
  const [notice, setNotice] = useState<FlashState | null>(null);
  const [restartKey, setRestartKey] = useState(0);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const continuousRef = useRef(continuous);
  const idleTimeoutMsRef = useRef(idleTimeoutMs);
  const closedRef = useRef(false);
  const processingRef = useRef(false);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioPrimedRef = useRef(false);
  const [dedupe] = useState<ScanDedupe>(() => createScanDedupe());

  // Keep the latest callbacks/props available to the long-lived camera effect (refs are only written in effects).
  useEffect(() => {
    onScanRef.current = onScan;
    onCloseRef.current = onClose;
    continuousRef.current = continuous;
    idleTimeoutMsRef.current = idleTimeoutMs;
  });

  const clearFlashTimer = () => {
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  };

  const clearIdleTimer = () => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  };

  const showFlash = (outcome: ScanOutcome) => {
    const status = outcome.status ?? 'ok';
    const message = outcome.message;

    clearFlashTimer();
    setFlash({ status, message });
    setNotice(message ? { status, message } : null);
    playScanSound(status);

    if (navigator.vibrate) {
      navigator.vibrate(status === 'error' ? [60, 40, 60] : 80);
    }

    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlash(null);
    }, status === 'ok' ? 700 : 4000);
  };

  const restartIdleTimer = () => {
    clearIdleTimer();
    if (!continuousRef.current) return;

    const timeout = idleTimeoutMsRef.current;
    if (!timeout || timeout <= 0) return;

    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      if (closedRef.current) return;
      closedRef.current = true;
      onCloseRef.current();
    }, timeout);
  };

  const handleClose = () => {
    // Mark closed synchronously so in-flight decode callbacks are dropped.
    closedRef.current = true;
    clearIdleTimer();
    clearFlashTimer();
    onCloseRef.current();
  };

  const handlePointerDown = () => {
    if (audioPrimedRef.current) return;
    audioPrimedRef.current = true;
    primeScanAudio();
  };

  const handleDecodedText = (decodedText: string) => {
    if (closedRef.current) return;

    if (continuousRef.current) {
      const check = dedupe.check(decodedText, Date.now());
      if (check === 'duplicate-hint') {
        showFlash({ status: 'warn', message: DUPLICATE_SCAN_HINT });
        return;
      }
      if (check !== 'accept') return;

      restartIdleTimer();

      let outcome: ScanOutcome = { status: 'ok' };
      try {
        const result = onScanRef.current(decodedText) as ScanOutcome | undefined;
        if (result) outcome = result;
      } catch (scanError) {
        console.error('onScan handler failed:', scanError);
        outcome = { status: 'error' };
      }

      showFlash(outcome);
      return;
    }

    // Single-shot mode: keep the previous behaviour (one scan, then stay locked).
    if (processingRef.current) return;
    processingRef.current = true;

    setIsProcessing(true);
    setIsSuccess(true);
    playScanSound('ok');
    if (navigator.vibrate) navigator.vibrate(100);

    setTimeout(() => {
      if (closedRef.current) return;
      onScanRef.current(decodedText);
    }, 500);
  };

  useEffect(() => {
    closedRef.current = false;
    primeScanAudio();

    return () => {
      closedRef.current = true;
      audioPrimedRef.current = false;
      clearFlashTimer();
      clearIdleTimer();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadCameras = async () => {
      try {
        const availableCameras = await Html5Qrcode.getCameras();
        if (cancelled) return;

        setCameras(availableCameras);
        const preferredCamera = getPreferredCamera(availableCameras);
        if (preferredCamera) {
          setSelectedCameraId(preferredCamera.id);
        }
      } catch (err) {
        console.warn('Unable to list cameras, falling back to environment camera', err);
      } finally {
        if (!cancelled) {
          setCameraLookupDone(true);
        }
      }
    };

    loadCameras();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!cameraLookupDone) return;

    let cancelled = false;

    const startScanner = async () => {
      try {
        setError(null);
        setIsSuccess(false);
        setIsProcessing(false);
        setIsScannerStarted(false);
        processingRef.current = false;

        const scanner = new Html5Qrcode(scannerId);
        scannerRef.current = scanner;

        await scanner.start(
          selectedCameraId || { facingMode: 'environment' },
          getScannerConfig(continuousRef.current),
          (decodedText) => handleDecodedText(decodedText),
          () => {
            // Keep scanning through frames that do not decode cleanly.
          },
        );

        await enableContinuousFocus(scanner);

        if (!cancelled) {
          setIsScannerStarted(true);
          restartIdleTimer();
        }
      } catch (err) {
        if (cancelled) return;

        const scannerError = err as Error;
        console.error('Scanner Error:', scannerError);
        setError(`ไม่สามารถเปิดกล้องได้: ${scannerError.message}`);
      }
    };

    startScanner();

    return () => {
      cancelled = true;
      clearIdleTimer();

      if (scannerRef.current?.isScanning) {
        scannerRef.current
          .stop()
          .then(() => scannerRef.current?.clear())
          .catch((err) => console.error('Error stopping scanner:', err));
      }
    };
    // onScan is intentionally excluded: it lives in onScanRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraLookupDone, selectedCameraId, restartKey]);

  useEffect(() => {
    if (!continuous) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (closedRef.current) return;

      const video = document.querySelector<HTMLVideoElement>(`#${scannerId} video`);
      if (!video) return;

      const stream = video.srcObject instanceof MediaStream ? video.srcObject : null;
      const hasEndedTrack = stream
        ? stream.getTracks().some((track) => track.readyState === 'ended')
        : false;

      // Restart the camera only when the preview is clearly broken (iOS lock/background).
      if (!stream || hasEndedTrack || video.paused) {
        setRestartKey((key) => key + 1);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [continuous]);

  const handleCameraChange = (cameraId: string) => {
    setSelectedCameraId(cameraId);
    localStorage.setItem(savedCameraKey, cameraId);
  };

  const activeStatus: ScanSound | null = continuous ? flash?.status ?? null : isSuccess ? 'ok' : null;

  if (variant === 'mobile') {
    const mobileRingClass =
      activeStatus === 'ok'
        ? 'ring-4 ring-[oklch(0.7_0.17_150)]'
        : activeStatus === 'warn'
          ? 'ring-4 ring-amber-400'
          : activeStatus === 'error'
            ? 'ring-4 ring-red-500'
            : 'ring-1 ring-white/20';

    return (
      <div
        className="fixed inset-0 z-[100] flex flex-col bg-[#0d1116] text-white"
        onPointerDown={handlePointerDown}
      >
        <div className="flex items-center gap-3 px-[18px] pb-3 pt-[max(env(safe-area-inset-top),20px)]">
          <button
            type="button"
            onClick={handleClose}
            aria-label="ปิดกล้อง"
            className="flex size-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-white/[0.12]"
          >
            <X size={20} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <p className="text-xs tracking-[0.14em] text-[#9aa3ad]">สแกนก่อน</p>
            <p className="truncate font-semibold">{title || 'สแกนบาร์โค้ด'}</p>
          </div>
          {continuous && cameras.length > 1 ? (
            <select
              value={selectedCameraId}
              onChange={(event) => handleCameraChange(event.target.value)}
              aria-label="เลือกกล้อง"
              className="min-h-11 w-24 shrink-0 rounded-full border border-white/10 bg-white/10 px-2 text-xs text-white outline-none"
            >
              {cameras.map((camera, index) => (
                <option key={camera.id} value={camera.id} className="text-gray-900">
                  {camera.label || `กล้อง ${index + 1}`}
                </option>
              ))}
            </select>
          ) : (
            <span className="size-11 shrink-0" aria-hidden="true" />
          )}
        </div>

        <div className={`flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto ${continuous ? 'px-3' : 'px-[18px] justify-center gap-4'}`}>
          <div className={`relative w-full max-w-md shrink-0 overflow-hidden rounded-[22px] bg-[#161b22] transition-colors ${continuous ? 'h-[40dvh] min-h-[220px]' : 'aspect-square'} ${mobileRingClass}`}>
            <div id={scannerId} className="h-full w-full" />

            {continuous && activeStatus === 'ok' && (
              <div className="pointer-events-none absolute right-3 top-3 rounded-full bg-[oklch(0.7_0.17_150)] p-1.5 text-[#08130d]">
                <CheckCircle size={28} />
              </div>
            )}

            {activeStatus === 'ok' && !continuous && (
              <div className="absolute inset-0 flex items-center justify-center bg-[oklch(0.7_0.17_150)]/25 backdrop-blur-sm">
                <CheckCircle className="text-[oklch(0.7_0.17_150)]" size={72} />
              </div>
            )}

            {!continuous && !error && isScannerStarted && !isSuccess && !isProcessing && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-[min(170px,80%)] w-[min(260px,85%)] rounded-[22px] border-[3px] border-white shadow-[0_0_0_2000px_rgba(13,17,22,0.45)]">
                  <div className="absolute inset-x-3.5 top-0 h-0.5 animate-[scan_2s_ease-in-out_infinite] bg-[oklch(0.7_0.17_150)] shadow-[0_0_12px_oklch(0.7_0.17_150)]" />
                </div>
              </div>
            )}

            {error && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#161b22] p-6 text-center">
                <p className="text-sm">{error}</p>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="flex min-h-11 min-w-24 items-center justify-center gap-2 rounded-full bg-white px-6 font-medium text-[#1d1f20]"
                >
                  <RotateCcw size={18} />
                  ลองใหม่
                </button>
              </div>
            )}
          </div>

          {continuous && (
            <div
              aria-live={notice?.status === 'error' ? 'assertive' : 'polite'}
              role={notice?.status === 'error' ? 'alert' : 'status'}
              className={`w-full max-w-md text-base font-semibold empty:-mt-3 ${
                notice?.message ? 'rounded-xl bg-white/[0.06] px-3 py-2 ' : ''
              }${
                notice?.status === 'error'
                  ? 'text-red-400'
                  : notice?.status === 'warn'
                    ? 'text-amber-300'
                    : 'text-[oklch(0.78_0.15_150)]'
              }`}
            >
              {notice?.message ?? ''}
            </div>
          )}

          {continuous && footer ? <div className="w-full max-w-md pb-2">{footer}</div> : null}

          {!continuous && <p className="text-[13px] text-[#c7ced6]">วางบาร์โค้ด GS1 หรือ QR ให้อยู่ในกรอบ</p>}

          {!continuous && cameras.length > 1 && (
            <label className="w-full max-w-md">
              <span className="mb-1.5 flex items-center gap-2 text-xs text-[#9aa3ad]">
                <Camera size={14} />
                เลือกกล้อง
              </span>
              <select
                value={selectedCameraId}
                onChange={(event) => handleCameraChange(event.target.value)}
                disabled={!continuous && (isProcessing || isSuccess)}
                className="min-h-11 w-full rounded-xl border border-white/10 bg-white/10 px-3 text-sm text-white outline-none disabled:opacity-50"
              >
                {cameras.map((camera, index) => (
                  <option key={camera.id} value={camera.id} className="text-gray-900">
                    {camera.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {continuous && (
          <div className="px-[18px] pb-[max(env(safe-area-inset-bottom),16px)] pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[52px] w-full min-w-24 rounded-2xl bg-[oklch(0.7_0.17_150)] px-6 text-base font-semibold text-[#08130d]"
            >
              {doneLabel}
            </button>
          </div>
        )}

        <style jsx global>{`
          @keyframes scan {
            0%, 100% { top: 0%; opacity: 0; }
            10% { opacity: 1; }
            50% { top: 100%; opacity: 1; }
            90% { opacity: 1; }
            95% { opacity: 0; }
          }
          #qr-reader__scan_region video {
            object-fit: cover !important;
            width: 100% !important;
            height: 100% !important;
          }
        `}</style>
      </div>
    );
  }

  const defaultBorderClass =
    activeStatus === 'ok'
      ? 'border-green-500'
      : activeStatus === 'warn'
        ? 'border-amber-400'
        : activeStatus === 'error'
          ? 'border-red-500'
          : 'border-white/20';

  return (
    <div
      className={`fixed inset-0 bg-black z-[100] flex flex-col items-center p-4 ${continuous ? 'justify-start overflow-hidden pt-[max(env(safe-area-inset-top),24px)]' : 'justify-center'}`}
      onPointerDown={handlePointerDown}
    >
      <div className={`w-full max-w-lg shrink-0 ${continuous ? 'h-[40dvh] min-h-[220px]' : 'aspect-square'} bg-gray-900 rounded-3xl overflow-hidden relative shadow-2xl border-2 transition-all duration-300 ${defaultBorderClass}`}>
        <div id={scannerId} className="w-full h-full" />

        {activeStatus === 'ok' && !continuous && (
          <div className="absolute inset-0 flex items-center justify-center bg-green-500/20 backdrop-blur-sm animate-in fade-in duration-200">
            <CheckCircle className="text-green-500" size={80} />
          </div>
        )}

        {!continuous && !error && isScannerStarted && !isSuccess && !isProcessing && (
          <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
            <div className="w-[250px] h-[250px] border-2 border-blue-500 rounded-lg animate-pulse">
              <div className="absolute top-0 left-0 w-4 h-4 border-t-4 border-l-4 border-white"></div>
              <div className="absolute top-0 right-0 w-4 h-4 border-t-4 border-r-4 border-white"></div>
              <div className="absolute bottom-0 left-0 w-4 h-4 border-b-4 border-l-4 border-white"></div>
              <div className="absolute bottom-0 right-0 w-4 h-4 border-b-4 border-r-4 border-white"></div>
              <div className="absolute top-0 left-0 w-full h-0.5 bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.8)] animate-[scan_2s_ease-in-out_infinite]"></div>
            </div>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gray-900 text-white p-6 text-center">
            <div className="w-16 h-16 bg-red-500/20 text-red-500 rounded-full flex items-center justify-center mb-4 text-3xl font-bold italic">!</div>
            <p className="mb-6">{error}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex min-h-11 min-w-24 items-center justify-center gap-2 rounded-full bg-white px-6 py-2 font-bold text-black"
            >
              <RotateCcw size={18} />
              ลองใหม่
            </button>
          </div>
        )}
      </div>

      {continuous && (
        <div
          aria-live={notice?.status === 'error' ? 'assertive' : 'polite'}
          role={notice?.status === 'error' ? 'alert' : 'status'}
          className={`mt-3 w-full max-w-lg text-sm font-medium ${
            notice?.message ? 'rounded-xl bg-white/[0.06] px-3 py-2 ' : ''
          }${
            notice?.status === 'error'
              ? 'text-red-400'
              : notice?.status === 'warn'
                ? 'text-amber-300'
                : 'text-green-400'
          }`}
        >
          {notice?.message ?? ''}
        </div>
      )}

      {continuous && footer ? <div className="mt-3 min-h-0 w-full max-w-lg flex-1 overflow-y-auto">{footer}</div> : null}

      <div className={`flex flex-col items-center gap-4 w-full ${continuous ? 'mt-3 shrink-0' : 'mt-8'}`}>
        {cameras.length > 1 && (
          <label className="w-full max-w-lg text-white">
            <span className="mb-2 flex items-center gap-2 text-xs font-black uppercase tracking-widest text-white/60">
              <Camera size={14} />
              เลือกกล้อง
            </span>
            <select
              value={selectedCameraId}
              onChange={(event) => handleCameraChange(event.target.value)}
              disabled={!continuous && (isProcessing || isSuccess)}
              className="min-h-11 w-full rounded-2xl border border-white/10 bg-white/10 px-4 py-3 text-sm font-bold text-white backdrop-blur-md outline-none disabled:opacity-50"
            >
              {cameras.map((camera, index) => (
                <option key={camera.id} value={camera.id} className="text-gray-900">
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}

        {!continuous && (
          <p className="text-white/60 text-sm font-medium animate-pulse">
            วางบาร์โค้ดให้อยู่ภายในกรอบ
          </p>
        )}

        <div className={continuous ? 'mt-2 flex w-full max-w-lg items-center gap-3' : 'flex gap-4'}>
          <button
            type="button"
            onClick={handleClose}
            aria-label="ปิดกล้อง"
            className={
              continuous
                ? 'flex size-12 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white rounded-full hover:bg-white/20 transition-colors backdrop-blur-md border border-white/10'
                : 'w-16 h-16 bg-white/10 text-white rounded-full flex items-center justify-center hover:bg-white/20 transition-colors backdrop-blur-md border border-white/10'
            }
          >
            <X size={continuous ? 24 : 32} />
          </button>

          {continuous && (
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[52px] min-w-24 flex-1 rounded-2xl bg-green-500 px-6 font-bold text-black transition-colors hover:bg-green-400"
            >
              {doneLabel}
            </button>
          )}
        </div>
      </div>

      <style jsx global>{`
        @keyframes scan {
          0%, 100% { top: 0%; opacity: 0; }
          10% { opacity: 1; }
          50% { top: 100%; opacity: 1; }
          90% { opacity: 1; }
          95% { opacity: 0; }
        }
        #qr-reader__scan_region video {
          object-fit: cover !important;
          width: 100% !important;
          height: 100% !important;
        }
      `}</style>
    </div>
  );
}
