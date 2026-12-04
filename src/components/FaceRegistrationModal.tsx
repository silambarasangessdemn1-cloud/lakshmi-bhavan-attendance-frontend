import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  RotateCcw,
} from 'lucide-react';
import { StaffMember } from '../types';
import { useStaff } from '../context/StaffContext';
import { useAuth } from '../context/AuthContext';
import {
  loadMediaPipeFaceLandmarker,
  getMediaPipeModelState,
  detectFaceFrameWithMediaPipe,
  drawMediaPipeOverlay,
  captureCompressedFrame,
  MediaPipeDetectionFrame,
} from '../utils/mediapipeFace';
import { StaffAvatar } from './StaffAvatar';

interface FaceRegistrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  staff: StaffMember;
  onSuccess?: () => void;
  onDeleted?: () => void;
}

const ENROLLMENT_POSES = [
  {
    id: 'front',
    shortLabel: 'Front',
    title: 'Sample 1 of 3: Straight Front',
    instruction: 'Look straight into the camera inside the frame.',
  },
  {
    id: 'angle',
    shortLabel: 'Slight Angle',
    title: 'Sample 2 of 3: Slight Angle',
    instruction: 'Turn your head slightly (~10°) while keeping your face visible.',
  },
  {
    id: 'natural',
    shortLabel: 'Natural',
    title: 'Sample 3 of 3: Natural Lighting',
    instruction: 'Look naturally at the camera for final InsightFace enrollment.',
  },
] as const;

const CAMERA_INIT_TIMEOUT_MS = 15000;

function waitForVideoReady(video: HTMLVideoElement, timeoutMs = CAMERA_INIT_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      resolve();
      return;
    }

    let settled = false;
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', checkReady);
      video.removeEventListener('loadeddata', checkReady);
      video.removeEventListener('canplay', checkReady);
      window.clearInterval(pollTimer);
      window.clearTimeout(failTimer);
    };

    const checkReady = () => {
      if (settled) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
      }
    };

    video.addEventListener('loadedmetadata', checkReady);
    video.addEventListener('loadeddata', checkReady);
    video.addEventListener('canplay', checkReady);
    const pollTimer = window.setInterval(checkReady, 100);
    const failTimer = window.setTimeout(() => {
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
  const msg = String(err?.message || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Camera permission denied — allow camera access in browser settings';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera found on this device. Please connect a webcam and retry.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app or tab. Close it and retry.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'Camera resolution constraints are not supported on this device.';
  }
  if (msg === 'CAMERA_TIMEOUT') {
    return 'Camera initialization timed out — verify browser permissions and retry.';
  }
  return err?.message || 'Unable to initialize camera or MediaPipe detector.';
}

export const FaceRegistrationModal: React.FC<FaceRegistrationModalProps> = ({
  isOpen,
  onClose,
  staff,
  onSuccess,
  onDeleted,
}) => {
  const { enrollStaffFace, deleteStaffFace, showToast } = useStaff();
  const { branches } = useAuth();

  const staffBranch = branches.find((b) => b.id === staff.branchId);
  const staffBranchDisplay = staffBranch
    ? `${staffBranch.name} (${staffBranch.code})`
    : staff.branchId || 'All / Unassigned Branch';

  const isEnrolledCurrentModel =
    Boolean(staff.faceEnrolled) && staff.faceEnrollmentStatus !== 'pending_reenrollment';

  const [mode, setMode] = useState<'view' | 'capture'>(() =>
    isEnrolledCurrentModel ? 'view' : 'capture'
  );
  const [isLoadingModel, setIsLoadingModel] = useState<boolean>(true);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetrySeq, setCameraRetrySeq] = useState<number>(0);
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(true);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(() => {
    if (import.meta.env.DEV) return true;
    try {
      return typeof window !== 'undefined' && window.location.search.includes('faceDebug=1');
    } catch {
      return false;
    }
  });
  const [diagInfo, setDiagInfo] = useState<{
    permissionStatus: string;
    cameraStatus: string;
    videoReadyState: number;
    videoDimensions: string;
    apiStatus: string;
    apiError: string | null;
  }>({
    permissionStatus: 'checking',
    cameraStatus: 'idle',
    videoReadyState: 0,
    videoDimensions: '0x0',
    apiStatus: 'idle',
    apiError: null,
  });

  const [frameState, setFrameState] = useState<MediaPipeDetectionFrame>({
    status: 'CAMERA_NOT_READY',
    faceCount: 0,
    brightness: 0,
    blinkScore: 0,
    yawRatio: 0,
    rollRatio: 0,
    isProperlyPositioned: false,
    message: 'Initializing camera',
  });

  const [capturedImages, setCapturedImages] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saveStatusMessage, setSaveStatusMessage] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [verifiedEnrollment, setVerifiedEnrollment] = useState<{
    templateCount: number;
    branchId: string;
    modelName?: string;
    modelVersion?: string;
  } | null>(null);
  const [registrationSuccess, setRegistrationSuccess] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animRef = useRef<number | null>(null);
  const isCapturingRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isComponentMounted = useRef<boolean>(true);
  const wasOpenRef = useRef<boolean>(false);

  const currentStepIdx = Math.min(capturedImages.length, ENROLLMENT_POSES.length - 1);
  const currentPose = ENROLLMENT_POSES[currentStepIdx];

  const stopCamera = useCallback(() => {
    if (animRef.current) {
      window.clearTimeout(animRef.current);
      animRef.current = null;
    }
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

  useEffect(() => {
    if (isOpen) {
      isComponentMounted.current = true;
      if (!wasOpenRef.current) {
        wasOpenRef.current = true;
        setRegistrationSuccess(false);
        setVerifiedEnrollment(null);
        setSaveStatusMessage(null);
        setCameraError(null);
        setSubmitError(null);
        setCapturedImages([]);
        setCameraEnabled(true);
        setIsCapturing(false);
        isCapturingRef.current = false;
        isSubmittingRef.current = false;
        setMode(isEnrolledCurrentModel ? 'view' : 'capture');
      }
    } else {
      wasOpenRef.current = false;
      stopCamera();
    }
    return () => {
      isComponentMounted.current = false;
      stopCamera();
    };
  }, [isOpen, isEnrolledCurrentModel, stopCamera]);

  useEffect(() => {
    if (!isOpen || mode !== 'capture' || !cameraEnabled) {
      stopCamera();
      return;
    }

    let isMounted = true;

    async function acquireCameraStream(): Promise<MediaStream> {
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
      throw lastErr || new Error('Unable to access camera.');
    }

    async function initCameraAndModel() {
      setIsLoadingModel(true);
      setCameraActive(false);
      setCameraError(null);
      setFrameState({
        status: 'CAMERA_NOT_READY',
        faceCount: 0,
        brightness: 0,
        blinkScore: 0,
        yawRatio: 0,
        rollRatio: 0,
        isProperlyPositioned: false,
        message: 'Loading face detection model',
      });

      if (
        typeof window !== 'undefined' &&
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setIsLoadingModel(false);
        setCameraError('Camera requires a secure HTTPS connection.');
        setDiagInfo((p) => ({ ...p, permissionStatus: 'blocked-insecure', cameraStatus: 'error' }));
        return;
      }

      if (!navigator?.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setIsLoadingModel(false);
        setCameraError('Unsupported browser: camera API is not available.');
        setDiagInfo((p) => ({ ...p, permissionStatus: 'unsupported', cameraStatus: 'error' }));
        return;
      }

      try {
        if (navigator.permissions?.query) {
          const perm = await navigator.permissions.query({ name: 'camera' as PermissionName });
          if (isMounted) setDiagInfo((p) => ({ ...p, permissionStatus: perm.state }));
        } else {
          setDiagInfo((p) => ({ ...p, permissionStatus: 'unavailable' }));
        }
      } catch {
        if (isMounted) setDiagInfo((p) => ({ ...p, permissionStatus: 'unavailable' }));
      }

      try {
        setDiagInfo((p) => ({ ...p, cameraStatus: 'loading mediapipe model' }));
        await loadMediaPipeFaceLandmarker();
        if (!isMounted) return;
        setIsLoadingModel(false);
        setDiagInfo((p) => ({ ...p, cameraStatus: 'initializing camera' }));

        const stream = await acquireCameraStream();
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
          setDiagInfo((p) => ({
            ...p,
            permissionStatus: 'granted',
            cameraStatus: 'ready',
            videoReadyState: vid.readyState,
            videoDimensions: `${vid.videoWidth}x${vid.videoHeight}`,
          }));
          startDetectionLoop();
        }
      } catch (err: any) {
        if (!isMounted) return;
        setIsLoadingModel(false);
        const msg = getCameraErrorMessage(err);
        setCameraError(msg);
        setDiagInfo((p) => ({
          ...p,
          permissionStatus:
            err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
              ? 'denied'
              : p.permissionStatus,
          cameraStatus: `error (${err?.name || 'failed'})`,
        }));
      }
    }

    initCameraAndModel();

    return () => {
      isMounted = false;
      stopCamera();
    };
  }, [isOpen, mode, cameraEnabled, cameraRetrySeq, stopCamera]);

  const startDetectionLoop = () => {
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

      if (!isCapturingRef.current && !isSubmittingRef.current) {
        try {
          const vid = videoRef.current;
          const next = detectFaceFrameWithMediaPipe(vid);
          setFrameState(next);
          if (overlayCanvasRef.current) {
            drawMediaPipeOverlay(overlayCanvasRef.current, vid, next);
          }
          setDiagInfo((p) => ({
            ...p,
            videoReadyState: vid.readyState,
            videoDimensions: `${vid.videoWidth}x${vid.videoHeight}`,
          }));
        } catch {
          // Skip transient frame error
        }
      }

      if (isComponentMounted.current && streamRef.current) {
        animRef.current = window.setTimeout(loop, 110);
      }
    };

    animRef.current = window.setTimeout(loop, 80);
  };

  const handleCaptureSample = async () => {
    if (isCapturingRef.current || isSubmittingRef.current) return;
    if (!videoRef.current || !streamRef.current || !cameraActive) {
      setSubmitError('Camera is not active yet. Start camera before capturing.');
      return;
    }

    isCapturingRef.current = true;
    setIsCapturing(true);
    setSubmitError(null);
    setSaveStatusMessage('Processing face capture…');

    try {
      const check = detectFaceFrameWithMediaPipe(videoRef.current);
      if (check.faceCount === 0) {
        setSubmitError('No face detected — position your face inside the frame and retry.');
        setSaveStatusMessage(null);
        return;
      }
      if (check.faceCount > 1) {
        setSubmitError('Multiple faces detected — ensure only one person is visible.');
        setSaveStatusMessage(null);
        return;
      }
      if (check.status === 'INSUFFICIENT_LIGHTING') {
        setSubmitError('Insufficient lighting — move to brighter even lighting and retry.');
        setSaveStatusMessage(null);
        return;
      }
      if (check.status === 'TOO_FAR') {
        setSubmitError('Move closer to the camera before capturing.');
        setSaveStatusMessage(null);
        return;
      }

      const imageDataUrl = captureCompressedFrame(videoRef.current, 640, 0.88);
      const nextImages =
        capturedImages.length >= ENROLLMENT_POSES.length
          ? [...capturedImages.slice(0, ENROLLMENT_POSES.length - 1), imageDataUrl]
          : [...capturedImages, imageDataUrl];

      setCapturedImages(nextImages);

      if (nextImages.length < ENROLLMENT_POSES.length) {
        setSaveStatusMessage(null);
        showToast(
          `${currentPose.shortLabel} captured (${nextImages.length}/${ENROLLMENT_POSES.length}). Next: ${ENROLLMENT_POSES[nextImages.length].shortLabel}.`,
          'info'
        );
        return;
      }

      isSubmittingRef.current = true;
      setIsSubmitting(true);
      setSaveStatusMessage('Saving face registration via InsightFace…');
      setDiagInfo((p) => ({ ...p, apiStatus: 'saving', apiError: null }));

      const res = await enrollStaffFace(staff.id, nextImages);
      if (!isComponentMounted.current) return;

      if (res.success && (res.verifiedCount || 0) >= nextImages.length) {
        setVerifiedEnrollment({
          templateCount: res.verifiedCount || nextImages.length,
          branchId: res.branchId || staff.branchId || '',
          modelName: res.modelName,
          modelVersion: res.modelVersion,
        });
        setDiagInfo((p) => ({
          ...p,
          apiStatus: `saved (${res.modelName || 'insightface'} · ${res.verifiedCount} samples)`,
          apiError: null,
        }));
        setRegistrationSuccess(true);
        setSaveStatusMessage(null);
        stopCamera();
        if (onSuccess) onSuccess();
      } else {
        const errMsg = res.message || 'Could not save face registration. Please retry.';
        setDiagInfo((p) => ({ ...p, apiStatus: 'failed', apiError: errMsg }));
        setSubmitError(errMsg);
        setSaveStatusMessage(null);
      }
    } catch (err: any) {
      if (!isComponentMounted.current) return;
      const msg = err?.message || 'Failed to enroll face. Please try again.';
      setDiagInfo((p) => ({ ...p, apiStatus: 'error', apiError: msg }));
      setSubmitError(msg);
      setSaveStatusMessage(null);
      showToast(msg, 'error');
    } finally {
      isCapturingRef.current = false;
      isSubmittingRef.current = false;
      if (isComponentMounted.current) {
        setIsCapturing(false);
        setIsSubmitting(false);
      }
    }
  };

  const handleDeleteFace = async () => {
    const confirm = window.confirm(
      `Remove face registration for "${staff.name}" (${staff.id})?\n\nThey will no longer be able to verify via face recognition until re-registered.`
    );
    if (!confirm) return;

    setIsSubmitting(true);
    try {
      const res = await deleteStaffFace(staff.id);
      if (res.success) {
        setCapturedImages([]);
        setMode('capture');
        if (onDeleted) onDeleted();
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to delete face registration.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const mpModel = getMediaPipeModelState();
  const canCapture =
    cameraActive &&
    cameraEnabled &&
    frameState.faceCount === 1 &&
    frameState.status !== 'INSUFFICIENT_LIGHTING' &&
    frameState.status !== 'TOO_FAR' &&
    !isCapturing &&
    !isSubmitting;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[94vh]"
      >
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <ScanFace className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                Face Registration
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  MediaPipe + InsightFace
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                {staff.name} &bull; <span className="font-mono">{staff.id}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {mode === 'capture' && !registrationSuccess && (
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
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          {registrationSuccess ? (
            <div className="py-6 text-center space-y-4 animate-in fade-in zoom-in-95 duration-200">
              <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center ring-8 ring-emerald-50">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div>
                <h4 className="text-lg font-bold text-slate-900">Face registered successfully</h4>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Encrypted face embeddings saved via InsightFace for server-verified attendance.
                </p>
              </div>
              <div className="mx-auto max-w-sm bg-slate-50 border border-slate-200 rounded-2xl p-3.5 text-left space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Employee Name</span>
                  <span className="font-bold text-slate-900">{staff.name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Employee ID</span>
                  <span className="font-mono font-semibold text-slate-800">{staff.id}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Branch</span>
                  <span className="font-semibold text-slate-800 text-right">{staffBranchDisplay}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Model / Templates</span>
                  <span className="font-bold text-emerald-700">
                    {verifiedEnrollment?.modelName || 'auraface-v1'} ({verifiedEnrollment?.templateCount || 3} samples)
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-md shadow-emerald-700/20 cursor-pointer"
              >
                Done
              </button>
            </div>
          ) : mode === 'view' && isEnrolledCurrentModel ? (
            <div className="space-y-4">
              <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-emerald-600/20">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-emerald-900">Biometric Profile Registered</span>
                    <span className="text-[10px] font-bold bg-emerald-200/80 text-emerald-800 px-2 py-0.5 rounded-full">
                      {staff.faceModelName || 'InsightFace'} &bull; {staff.faceTemplateCount || 3} samples
                    </span>
                  </div>
                  <p className="text-xs text-emerald-700/80 mt-0.5">
                    Server-verified embeddings encrypted at rest for attendance recognition.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80">
                <StaffAvatar name={staff.name} photo={staff.photo} size="md" />
                <div className="flex-1 min-w-0 text-xs">
                  <p className="font-bold text-slate-800 truncate">{staff.name}</p>
                  <p className="text-slate-500 font-mono text-[11px]">{staff.id} &bull; {staffBranchDisplay}</p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleDeleteFace}
                  disabled={isSubmitting}
                  className="px-3.5 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 border border-rose-200 rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Registration</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCapturedImages([]);
                    setCameraError(null);
                    setSubmitError(null);
                    setMode('capture');
                  }}
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Re-register Face</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              {staff.faceEnrollmentStatus === 'pending_reenrollment' && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Legacy face data requires re-enrollment with the updated MediaPipe + InsightFace system before attendance scanning.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-3 gap-1.5">
                {ENROLLMENT_POSES.map((pose, idx) => {
                  const isDone = idx < capturedImages.length;
                  const isCurrent = idx === capturedImages.length;
                  return (
                    <div
                      key={pose.id}
                      className={`px-2 py-1.5 rounded-xl border text-center transition-all ${
                        isDone
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                          : isCurrent
                          ? 'bg-slate-900 border-slate-900 text-white shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-400'
                      }`}
                    >
                      <span className="text-[10px] font-bold block truncate">
                        {isDone ? '✓ ' : `${idx + 1}. `}
                        {pose.shortLabel}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="px-3.5 py-2.5 bg-indigo-50/80 border border-indigo-200 rounded-xl flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-indigo-950">{currentPose.title}</p>
                  <p className="text-[11px] text-indigo-700">{currentPose.instruction}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setCameraEnabled((v) => !v)}
                    className="px-2 py-1 text-[11px] font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 rounded-lg cursor-pointer"
                  >
                    {cameraEnabled ? 'Stop Cam' : 'Start Cam'}
                  </button>
                  {capturedImages.length > 0 && !isSubmitting && (
                    <button
                      type="button"
                      onClick={() => {
                        setCapturedImages([]);
                        setSubmitError(null);
                      }}
                      className="px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>
              </div>

              {saveStatusMessage && (
                <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-xs text-indigo-800 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 text-indigo-600 shrink-0 animate-spin" />
                  <span>{saveStatusMessage}</span>
                </div>
              )}

              {submitError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              {showDiagnostics && (
                <div className="p-2.5 bg-slate-900 text-slate-200 rounded-xl font-mono text-[10px] grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 border border-slate-700">
                  <div>Permission: <span className="text-sky-300">{diagInfo.permissionStatus}</span></div>
                  <div>Camera: <span className={cameraError ? 'text-rose-400' : 'text-emerald-400'}>{diagInfo.cameraStatus}</span></div>
                  <div>Video: <span className="text-sky-300">ready={diagInfo.videoReadyState} ({diagInfo.videoDimensions})</span></div>
                  <div>MediaPipe: <span className={mpModel.error ? 'text-rose-400' : 'text-emerald-400'}>{mpModel.status}</span></div>
                  <div>Faces: <span className="text-sky-300">{frameState.faceCount} · light={frameState.brightness}</span></div>
                  <div>Capture: <span className={canCapture ? 'text-emerald-400' : 'text-amber-400'}>{canCapture ? 'enabled' : 'disabled'}</span></div>
                  <div>API Status: <span className={diagInfo.apiError ? 'text-rose-400' : 'text-emerald-400'}>{diagInfo.apiStatus}</span></div>
                  <div>Samples: <span className="text-slate-300">{capturedImages.length}/3 ({staff.id})</span></div>
                </div>
              )}

              <div className="relative w-full aspect-4/3 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 shadow-inner flex items-center justify-center">
                {isLoadingModel && cameraEnabled && !cameraError && (
                  <div className="absolute inset-0 bg-slate-950/90 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                    <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
                    <p className="text-xs font-medium text-slate-300">Loading face detection model</p>
                    <p className="text-[10px] text-slate-500">Initializing camera &amp; MediaPipe FaceLandmarker</p>
                  </div>
                )}

                {!cameraEnabled ? (
                  <div className="p-6 text-center text-slate-300 space-y-2">
                    <Camera className="w-10 h-10 mx-auto text-slate-400" />
                    <p className="text-xs font-semibold text-white">Camera paused</p>
                    <button
                      type="button"
                      onClick={() => setCameraEnabled(true)}
                      className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl cursor-pointer"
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
                      className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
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
                    <div className="absolute bottom-3 left-0 right-0 pointer-events-none flex justify-center px-3">
                      <span
                        className={`px-3 py-1 rounded-full text-[11px] font-bold backdrop-blur-md transition-colors ${
                          frameState.status === 'MULTIPLE_FACES'
                            ? 'bg-rose-600/90 text-white'
                            : frameState.isProperlyPositioned
                            ? 'bg-emerald-500/90 text-white ring-1 ring-emerald-400'
                            : frameState.faceCount === 1
                            ? 'bg-amber-500/90 text-white'
                            : 'bg-slate-900/80 text-slate-300'
                        }`}
                      >
                        {saveStatusMessage || (cameraActive ? frameState.message : 'Initializing camera')}
                      </span>
                    </div>
                  </>
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
                <p className="text-[11px] text-slate-500 text-center sm:text-left">
                  Capture {ENROLLMENT_POSES.length} natural poses cleanly inside the frame ({capturedImages.length}/3 done).
                </p>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  {isEnrolledCurrentModel && (
                    <button
                      type="button"
                      onClick={() => {
                        setCapturedImages([]);
                        setMode('view');
                      }}
                      className="px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCaptureSample}
                    disabled={!canCapture}
                    className="flex-1 sm:flex-initial px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isCapturing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Capturing face…</span>
                      </>
                    ) : isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Saving face registration…</span>
                      </>
                    ) : (
                      <>
                        <Camera className="w-4 h-4" />
                        <span>
                          {capturedImages.length < ENROLLMENT_POSES.length - 1
                            ? `Capture ${currentPose.shortLabel} (${capturedImages.length + 1}/3)`
                            : 'Capture Final & Save (3/3)'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
