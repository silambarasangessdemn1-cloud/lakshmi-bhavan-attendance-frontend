import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ScanFace,
  X,
  Camera,
  AlertCircle,
  Loader2,
  Building2,
  RefreshCw,
  Volume2,
  VolumeX,
  ShieldCheck,
} from 'lucide-react';
import { useStaff } from '../context/StaffContext';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { FaceChallenge, FaceMarkResult } from '../types';
import {
  loadMediaPipeFaceLandmarker,
  getMediaPipeModelState,
  detectFaceFrameWithMediaPipe,
  drawMediaPipeOverlay,
  captureCompressedFrame,
  MediaPipeDetectionFrame,
} from '../utils/mediapipeFace';
import {
  FaceScanPopupState,
  buildAttendanceResultPopup,
  buildAttendanceSaveFailedPopup,
} from '../utils/faceAttendanceFeedback';
import { FaceScanResultPopup } from './FaceScanResultPopup';

interface FaceAttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedDate?: string;
  onAttendanceRecordedSuccess?: (popup: FaceScanPopupState) => void;
}

const CAMERA_INIT_TIMEOUT_MS = 15000;

function playChime(success = true) {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    if (success) {
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15);
    } else {
      osc.frequency.setValueAtTime(320, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + 0.2);
    }
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Ignore audio errors
  }
}

function waitForVideoReady(video: HTMLVideoElement, timeoutMs = CAMERA_INIT_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', check);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('canplay', check);
      window.clearInterval(poll);
      window.clearTimeout(timer);
    };
    const check = () => {
      if (settled) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
      }
    };
    video.addEventListener('loadedmetadata', check);
    video.addEventListener('loadeddata', check);
    video.addEventListener('canplay', check);
    const poll = window.setInterval(check, 100);
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('CAMERA_TIMEOUT'));
      }
    }, timeoutMs);
  });
}

function getCameraErrorMessage(err: any): string {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Camera permission denied — allow camera access in browser settings.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera detected on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app or tab.';
  }
  if (err?.message === 'CAMERA_TIMEOUT') {
    return 'Camera initialization timed out — verify camera access and retry.';
  }
  return err?.message || 'Unable to access camera.';
}

export const FaceAttendanceModal: React.FC<FaceAttendanceModalProps> = ({
  isOpen,
  onClose,
  onAttendanceRecordedSuccess,
}) => {
  const { verifyFaceAttendance, showToast } = useStaff();
  const { activeBranchId, branches, isSuperAdmin } = useAuth();

  const [selectedBranchId, setSelectedBranchId] = useState<string>(activeBranchId || 'all');
  const [attendanceAction, setAttendanceAction] = useState<'auto' | 'check-in' | 'check-out'>('auto');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(true);
  const [cameraRetrySeq, setCameraRetrySeq] = useState<number>(0);

  const [isLoadingModel, setIsLoadingModel] = useState<boolean>(true);
  const [isLoadingChallenge, setIsLoadingChallenge] = useState<boolean>(true);
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<FaceChallenge | null>(null);

  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('Initializing camera');
  const [livenessHint, setLivenessHint] = useState<string>('');
  const [frameDebug, setFrameDebug] = useState<{
    faceCount: number;
    brightness: number;
    blinkScore: number;
    yawRatio: number;
  }>({ faceCount: 0, brightness: 0, blinkScore: 0, yawRatio: 0 });
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(() => {
    if (import.meta.env.DEV) return true;
    try {
      return typeof window !== 'undefined' && window.location.search.includes('faceDebug=1');
    } catch {
      return false;
    }
  });

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [resultPopup, setResultPopup] = useState<FaceScanPopupState | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<{
    staffId: string;
    staffName: string;
    status: string;
    imageBase64: string;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const isPausedRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isClosingAfterSuccessRef = useRef<boolean>(false);
  const isComponentMounted = useRef<boolean>(true);

  // Active liveness tracking refs
  const readyFramesRef = useRef<number>(0);
  const sawBlinkPeakRef = useRef<boolean>(false);
  const sawTurnPeakRef = useRef<boolean>(false);

  const challengeRef = useRef<FaceChallenge | null>(challenge);
  const selectedBranchRef = useRef<string>(selectedBranchId);
  const attendanceActionRef = useRef<'auto' | 'check-in' | 'check-out'>(attendanceAction);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const verifyFaceAttendanceRef = useRef(verifyFaceAttendance);
  const onCloseRef = useRef(onClose);
  const onAttendanceRecordedSuccessRef = useRef(onAttendanceRecordedSuccess);

  useEffect(() => {
    challengeRef.current = challenge;
  }, [challenge]);
  useEffect(() => {
    selectedBranchRef.current = selectedBranchId;
  }, [selectedBranchId]);
  useEffect(() => {
    attendanceActionRef.current = attendanceAction;
  }, [attendanceAction]);
  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);
  useEffect(() => {
    verifyFaceAttendanceRef.current = verifyFaceAttendance;
  }, [verifyFaceAttendance]);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    onAttendanceRecordedSuccessRef.current = onAttendanceRecordedSuccess;
  }, [onAttendanceRecordedSuccess]);

  const resetLivenessProgress = useCallback(() => {
    readyFramesRef.current = 0;
    sawBlinkPeakRef.current = false;
    sawTurnPeakRef.current = false;
  }, []);

  const stopCamera = useCallback(() => {
    if (animFrameRef.current) {
      window.clearTimeout(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    isSubmittingRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
    setCameraActive(false);
  }, []);

  const fetchChallenge = useCallback(
    async (branchToFetch: string) => {
      setIsLoadingChallenge(true);
      setChallengeError(null);
      try {
        const data = await api.getFaceChallenge(branchToFetch);
        if (isComponentMounted.current) {
          setChallenge(data);
          challengeRef.current = data;
          resetLivenessProgress();
        }
      } catch (err: any) {
        const msg = err?.message || 'Could not initialize server verification session.';
        if (isComponentMounted.current) {
          setChallenge(null);
          challengeRef.current = null;
          setChallengeError(msg);
        }
        showToast(msg, 'error');
      } finally {
        if (isComponentMounted.current) {
          setIsLoadingChallenge(false);
        }
      }
    },
    [resetLivenessProgress, showToast]
  );

  useEffect(() => {
    if (isOpen) {
      isComponentMounted.current = true;
      isPausedRef.current = false;
      isClosingAfterSuccessRef.current = false;
      setResultPopup(null);
      setConflictPrompt(null);
      setCameraEnabled(true);
      resetLivenessProgress();

      const initialBranch = activeBranchId || 'all';
      setSelectedBranchId(initialBranch);
      selectedBranchRef.current = initialBranch;
      void fetchChallenge(initialBranch);
    } else {
      stopCamera();
    }
    return () => {
      isComponentMounted.current = false;
      stopCamera();
    };
  }, [isOpen, activeBranchId, fetchChallenge, resetLivenessProgress, stopCamera]);

  const handleBranchChange = (newBranchId: string) => {
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    setSelectedBranchId(newBranchId);
    selectedBranchRef.current = newBranchId;
    isPausedRef.current = false;
    setResultPopup(null);
    setConflictPrompt(null);
    resetLivenessProgress();
    void fetchChallenge(newBranchId);
  };

  const closeResultPopup = useCallback(() => {
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (!isComponentMounted.current) return;
    setResultPopup(null);
    resetLivenessProgress();
    isPausedRef.current = false;
    void fetchChallenge(selectedBranchRef.current);
  }, [fetchChallenge, resetLivenessProgress]);

  const showRetryPopup = useCallback(
    (popup: FaceScanPopupState) => {
      if (!isComponentMounted.current) return;
      if (resumeTimerRef.current) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      isPausedRef.current = true;
      resetLivenessProgress();
      setResultPopup(popup);
      resumeTimerRef.current = window.setTimeout(() => {
        closeResultPopup();
      }, 8000);
    },
    [closeResultPopup, resetLivenessProgress]
  );

  const submitCapturedFrame = useCallback(
    async (imageBase64: string, overrideStatus = false) => {
      if (isSubmittingRef.current || isClosingAfterSuccessRef.current) return;
      isSubmittingRef.current = true;
      isPausedRef.current = true;
      setIsProcessing(true);
      setStatusMessage('Processing face recognition');
      setLivenessHint('');

      try {
        let activeChallenge = challengeRef.current;
        if (!activeChallenge || overrideStatus) {
          activeChallenge = await api.getFaceChallenge(selectedBranchRef.current);
          challengeRef.current = activeChallenge;
          if (isComponentMounted.current) setChallenge(activeChallenge);
        }

        const res: FaceMarkResult = await verifyFaceAttendanceRef.current({
          imageBase64,
          branchId: selectedBranchRef.current,
          action: attendanceActionRef.current,
          overrideStatus,
          challengeNonce: activeChallenge.nonce,
          challengeVerified: true,
        });

        if (!isComponentMounted.current) return;

        if (res.conflict && res.staff) {
          setConflictPrompt({
            staffId: res.staff.id,
            staffName: res.staff.name,
            status: res.currentStatus || 'absent',
            imageBase64,
          });
          if (soundEnabledRef.current) playChime(false);
          return;
        }

        const popup = buildAttendanceResultPopup(res);

        if (popup.kind === 'match_success') {
          isClosingAfterSuccessRef.current = true;
          setStatusMessage('Attendance successfully recorded');
          setConflictPrompt(null);
          if (soundEnabledRef.current) playChime(true);
          stopCamera();
          if (onAttendanceRecordedSuccessRef.current) {
            onAttendanceRecordedSuccessRef.current(popup);
          } else {
            onCloseRef.current();
          }
          return;
        }

        if (popup.kind === 'already_completed') {
          if (soundEnabledRef.current) playChime(true);
        } else {
          if (soundEnabledRef.current) playChime(false);
        }

        setConflictPrompt(null);
        setStatusMessage(
          popup.kind === 'not_matched' ? 'Employee not recognized' : popup.title
        );
        showRetryPopup(popup);
      } catch (err: any) {
        if (!isComponentMounted.current) return;
        if (soundEnabledRef.current) playChime(false);
        setConflictPrompt(null);
        showRetryPopup(
          buildAttendanceSaveFailedPopup(
            {},
            err?.message || 'Face recognition backend request failed.'
          )
        );
      } finally {
        if (!isClosingAfterSuccessRef.current) {
          isSubmittingRef.current = false;
        }
        if (isComponentMounted.current) {
          setIsProcessing(false);
        }
      }
    },
    [showRetryPopup, stopCamera]
  );

  const submitCapturedFrameRef = useRef(submitCapturedFrame);
  useEffect(() => {
    submitCapturedFrameRef.current = submitCapturedFrame;
  }, [submitCapturedFrame]);

  useEffect(() => {
    if (!isOpen || !cameraEnabled) {
      stopCamera();
      return;
    }

    let isMounted = true;

    async function acquireStream(): Promise<MediaStream> {
      const candidates: MediaStreamConstraints[] = [
        { video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false },
        { video: { facingMode: 'user' }, audio: false },
        { video: true, audio: false },
      ];
      let lastErr: any = null;
      for (const constraints of candidates) {
        try {
          const streamPromise = navigator.mediaDevices.getUserMedia(constraints);
          const timeoutPromise = new Promise<never>((_, reject) => {
            window.setTimeout(() => reject(new Error('CAMERA_TIMEOUT')), CAMERA_INIT_TIMEOUT_MS);
          });
          return await Promise.race([streamPromise, timeoutPromise]);
        } catch (err: any) {
          lastErr = err;
          if (err?.name !== 'OverconstrainedError' && err?.name !== 'ConstraintNotSatisfiedError') {
            throw err;
          }
        }
      }
      throw lastErr || new Error('Unable to start camera.');
    }

    async function init() {
      setIsLoadingModel(true);
      setCameraError(null);
      setStatusMessage('Loading face detection model');

      if (
        typeof window !== 'undefined' &&
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setIsLoadingModel(false);
        setCameraError('Camera requires an HTTPS connection.');
        return;
      }
      if (!navigator?.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setIsLoadingModel(false);
        setCameraError('Unsupported browser: webcam API is unavailable.');
        return;
      }

      try {
        await loadMediaPipeFaceLandmarker();
        if (!isMounted) return;
        setIsLoadingModel(false);
        setStatusMessage('Initializing camera');

        const stream = await acquireStream();
        if (!isMounted || !isComponentMounted.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          const vid = videoRef.current;
          vid.srcObject = stream;
          await vid.play();
          await waitForVideoReady(vid);
          if (!isMounted || !isComponentMounted.current) {
            stopCamera();
            return;
          }
          setCameraActive(true);
          setStatusMessage('Position your face inside the frame');
          startScanningLoop();
        }
      } catch (err: any) {
        if (!isMounted) return;
        setIsLoadingModel(false);
        setCameraError(getCameraErrorMessage(err));
      }
    }

    init();

    return () => {
      isMounted = false;
      stopCamera();
    };
  }, [isOpen, cameraEnabled, cameraRetrySeq, stopCamera]);

  const startScanningLoop = () => {
    const loop = () => {
      if (
        !videoRef.current ||
        !streamRef.current ||
        videoRef.current.paused ||
        videoRef.current.ended ||
        !isComponentMounted.current
      ) {
        return;
      }

      if (isPausedRef.current || isSubmittingRef.current || isClosingAfterSuccessRef.current) {
        animFrameRef.current = window.setTimeout(loop, 180);
        return;
      }

      try {
        const vid = videoRef.current;
        const frame: MediaPipeDetectionFrame = detectFaceFrameWithMediaPipe(vid);
        if (
          !isComponentMounted.current ||
          !streamRef.current ||
          isPausedRef.current ||
          isClosingAfterSuccessRef.current
        ) {
          return;
        }

        if (overlayCanvasRef.current) {
          drawMediaPipeOverlay(overlayCanvasRef.current, vid, frame);
        }
        setFrameDebug({
          faceCount: frame.faceCount,
          brightness: frame.brightness,
          blinkScore: Number(frame.blinkScore.toFixed(2)),
          yawRatio: Number(frame.yawRatio.toFixed(2)),
        });

        const currentChallenge = challengeRef.current;
        if (!currentChallenge || currentChallenge.activeEnrolledCount === 0) {
          resetLivenessProgress();
          setStatusMessage(
            currentChallenge && currentChallenge.activeEnrolledCount === 0
              ? 'No enrolled employees in this branch'
              : 'Loading verification session...'
          );
          setLivenessHint('');
          animFrameRef.current = window.setTimeout(loop, 180);
          return;
        }

        if (frame.status !== 'READY' || !frame.isProperlyPositioned) {
          resetLivenessProgress();
          setStatusMessage(frame.message);
          setLivenessHint('');
          animFrameRef.current = window.setTimeout(loop, 120);
          return;
        }

        // Face detected & properly positioned — evaluate MediaPipe active liveness challenge
        readyFramesRef.current += 1;
        setStatusMessage('Face detected');

        if (currentChallenge.challengeType === 'blink') {
          if (frame.blinkScore >= 0.36) {
            sawBlinkPeakRef.current = true;
          }
          const challengePassed =
            readyFramesRef.current >= 2 && sawBlinkPeakRef.current && frame.blinkScore < 0.28;

          if (!challengePassed) {
            setLivenessHint('Blink naturally once to verify live presence');
            animFrameRef.current = window.setTimeout(loop, 95);
            return;
          }
        } else {
          if (Math.abs(frame.yawRatio) >= 0.13) {
            sawTurnPeakRef.current = true;
          }
          const challengePassed =
            readyFramesRef.current >= 2 &&
            sawTurnPeakRef.current &&
            Math.abs(frame.yawRatio) <= 0.12;

          if (!challengePassed) {
            setLivenessHint('Slightly turn your head once and look back');
            animFrameRef.current = window.setTimeout(loop, 95);
            return;
          }
        }

        // All client MediaPipe detection + quality + active liveness checks passed:
        // capture ONE compressed frame and send to Node -> Python InsightFace
        const imageBase64 = captureCompressedFrame(vid, 640, 0.88);
        setLivenessHint('Liveness confirmed');
        void submitCapturedFrameRef.current(imageBase64, false);
        return;
      } catch {
        resetLivenessProgress();
      }

      if (isComponentMounted.current && streamRef.current) {
        animFrameRef.current = window.setTimeout(loop, 120);
      }
    };

    animFrameRef.current = window.setTimeout(loop, 100);
  };

  const handleManualCancelConflict = () => {
    setConflictPrompt(null);
    resetLivenessProgress();
    isPausedRef.current = false;
    void fetchChallenge(selectedBranchId);
  };

  if (!isOpen) return null;

  const mpModel = getMediaPipeModelState();

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/80 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]"
      >
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center">
              <ScanFace className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white">Face Recognition Attendance</h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                  MediaPipe + InsightFace
                </span>
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400">
                <Building2 className="w-3.5 h-3.5 text-slate-500" />
                {isSuperAdmin && branches.length > 0 ? (
                  <select
                    value={selectedBranchId}
                    onChange={(e) => handleBranchChange(e.target.value)}
                    className="bg-slate-800 border border-slate-700 text-emerald-300 font-bold text-xs rounded-md px-1.5 py-0.5 focus:outline-hidden cursor-pointer"
                  >
                    <option value="all">🌐 All Branches</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        🏢 {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span>
                    {branches.find((b) => b.id === selectedBranchId)?.name || 'Active Branch'}
                  </span>
                )}
                <span>&bull;</span>
                <span className="text-emerald-400 font-semibold">
                  {challenge?.activeEnrolledCount ?? 0} enrolled
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowDiagnostics((v) => !v)}
              className={`px-2 py-1 text-[10px] font-semibold rounded-lg border transition-colors cursor-pointer ${
                showDiagnostics
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-800 text-slate-300 border-slate-700 hover:text-white'
              }`}
            >
              Diagnostics
            </button>
            <button
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
            >
              {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider">Mode:</span>
            <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 border border-slate-200">
              {(['auto', 'check-in', 'check-out'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAttendanceAction(m)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                    attendanceAction === m
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m === 'auto' ? 'Smart Auto' : m === 'check-in' ? 'In Only' : 'Out Only'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Server Verified</span>
            </span>
            <button
              type="button"
              onClick={() => setCameraEnabled((prev) => !prev)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-bold border bg-white text-slate-700 border-slate-200 hover:bg-slate-100 cursor-pointer"
            >
              {cameraEnabled ? 'Stop Camera' : 'Start Camera'}
            </button>
          </div>
        </div>

        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto relative">
          {conflictPrompt && (
            <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl space-y-3 animate-in fade-in">
              <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
                <AlertCircle className="w-5 h-5 text-amber-600" />
                <span>Attendance Conflict Detected</span>
              </div>
              <p className="text-xs text-amber-800">
                <strong>{conflictPrompt.staffName}</strong> was previously marked{' '}
                <span className="font-bold uppercase px-1.5 py-0.5 rounded-md bg-amber-200/80">
                  {conflictPrompt.status}
                </span>{' '}
                today. Overwrite to <strong>Present</strong>?
              </p>
              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleManualCancelConflict}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Keep {conflictPrompt.status.toUpperCase()}
                </button>
                <button
                  type="button"
                  onClick={() => void submitCapturedFrame(conflictPrompt.imageBase64, true)}
                  disabled={isProcessing}
                  className="px-4 py-1.5 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Overwrite to Present</span>
                </button>
              </div>
            </div>
          )}

          <div className="relative w-full aspect-16/10 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 shadow-inner flex items-center justify-center">
            {isLoadingModel && cameraEnabled && !cameraError && (
              <div className="absolute inset-0 bg-slate-950/95 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
                <p className="text-xs font-semibold text-slate-200">Loading face detection model</p>
                <p className="text-[10px] text-slate-500">MediaPipe Tasks Vision FaceLandmarker</p>
              </div>
            )}

            {isProcessing && (
              <div className="absolute inset-0 bg-slate-950/75 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center backdrop-blur-xs">
                <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
                <p className="text-xs font-semibold text-white">Processing face recognition</p>
                <p className="text-[10px] text-slate-300">Verifying identity &amp; liveness on server...</p>
              </div>
            )}

            {!cameraEnabled ? (
              <div className="p-6 text-center text-slate-300 space-y-2">
                <Camera className="w-10 h-10 mx-auto text-slate-400" />
                <p className="text-xs font-semibold text-white">Camera stopped</p>
                <button
                  type="button"
                  onClick={() => setCameraEnabled(true)}
                  className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl cursor-pointer"
                >
                  Start Camera
                </button>
              </div>
            ) : cameraError ? (
              <div className="p-6 text-center text-rose-300 space-y-3">
                <AlertCircle className="w-10 h-10 mx-auto text-rose-400" />
                <p className="text-xs font-semibold text-white">{cameraError}</p>
                <button
                  type="button"
                  onClick={() => setCameraRetrySeq((n) => n + 1)}
                  className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Camera</span>
                </button>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full object-cover transform -scale-x-100"
                />
                <canvas
                  ref={overlayCanvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                />
                <div className="absolute bottom-3 left-0 right-0 pointer-events-none flex flex-col items-center gap-1.5 px-3">
                  <span className="px-3.5 py-1 rounded-full text-[11px] font-bold bg-slate-900/85 text-white backdrop-blur-md shadow-sm">
                    {statusMessage}
                  </span>
                  {livenessHint && (
                    <span className="px-3 py-0.5 rounded-full text-[11px] font-bold bg-emerald-600/90 text-white shadow-sm">
                      {livenessHint}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          {challengeError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="truncate">{challengeError}</span>
              </div>
              <button
                type="button"
                onClick={() => void fetchChallenge(selectedBranchId)}
                className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-[11px] shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {!challengeError &&
            !isLoadingChallenge &&
            challenge &&
            challenge.activeEnrolledCount === 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  No InsightFace-enrolled employees found in this branch.
                  {challenge.pendingReenrollmentCount > 0
                    ? ` (${challenge.pendingReenrollmentCount} employee(s) with legacy face profiles require re-enrollment in Staff Directory.)`
                    : ' Please enroll employee faces in Staff Directory first.'}
                </span>
              </div>
            )}

          {showDiagnostics && (
            <div className="p-3 bg-slate-950 text-slate-200 rounded-2xl border border-slate-800 font-mono text-[10px] grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
              <div>MediaPipe: <span className={mpModel.error ? 'text-rose-400' : 'text-emerald-400'}>{mpModel.status}</span></div>
              <div>Camera: <span className={cameraActive ? 'text-emerald-400' : 'text-amber-400'}>{cameraActive ? 'active' : 'inactive'}</span></div>
              <div>Faces: <span className="text-sky-300">{frameDebug.faceCount} · bright={frameDebug.brightness}</span></div>
              <div>Liveness: <span className="text-sky-300">blink={frameDebug.blinkScore} · yaw={frameDebug.yawRatio}</span></div>
              <div>Challenge: <span className="text-amber-300">{challenge?.challengeType || 'none'} ({challenge ? 'ready' : 'missing'})</span></div>
              <div>Backend Model: <span className="text-emerald-300">{challenge?.modelName || '—'} v{challenge?.modelVersion || '—'}</span></div>
            </div>
          )}
        </div>

        {resultPopup && (
          <FaceScanResultPopup
            popup={resultPopup}
            onClose={closeResultPopup}
            footerNote="Closes automatically in 8s · Scanner paused while viewing"
          />
        )}
      </div>
    </div>
  );
};
