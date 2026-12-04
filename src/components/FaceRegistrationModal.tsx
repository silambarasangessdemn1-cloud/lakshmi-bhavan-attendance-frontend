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
  loadFaceRecognitionModels,
  getModelLoadState,
  detectFaceInVideo,
  isValidFaceDescriptor,
  calculateEuclideanDistance,
  FaceDetectionResult,
} from '../utils/faceRecognition';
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
    title: 'Step 1 of 4: Straight Front',
    instruction: 'Look straight into the camera with a neutral expression.',
  },
  {
    id: 'left',
    shortLabel: 'Slight Left',
    title: 'Step 2 of 4: Slight Left',
    instruction: 'Turn head slightly left (~10°) while keeping both eyes visible.',
  },
  {
    id: 'right',
    shortLabel: 'Slight Right',
    title: 'Step 3 of 4: Slight Right',
    instruction: 'Turn head slightly right (~10°) while keeping both eyes visible.',
  },
  {
    id: 'natural',
    shortLabel: 'Natural',
    title: 'Step 4 of 4: Normal Pose',
    instruction: 'Look naturally at the camera under normal room lighting.',
  },
] as const;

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

  const [mode, setMode] = useState<'view' | 'capture'>(() =>
    staff.faceEnrolled ? 'view' : 'capture'
  );
  const [isLoadingModels, setIsLoadingModels] = useState<boolean>(true);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectionState, setDetectionState] = useState<{
    detected: boolean;
    isCentered: boolean;
    multipleFaces: boolean;
    faceCount: number;
    score: number;
    descriptorLength: number;
    descriptorValid: boolean;
    message: string;
    descriptor: number[] | null;
  }>({
    detected: false,
    isCentered: false,
    multipleFaces: false,
    faceCount: 0,
    score: 0,
    descriptorLength: 0,
    descriptorValid: false,
    message: 'Aligning camera...',
    descriptor: null,
  });

  const [capturedSamples, setCapturedSamples] = useState<number[][]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saveStatusMessage, setSaveStatusMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [verifiedEnrollment, setVerifiedEnrollment] = useState<{
    templateCount: number;
    branchId: string;
  } | null>(null);
  const [registrationSuccess, setRegistrationSuccess] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const isComponentMounted = useRef<boolean>(true);
  const wasOpenRef = useRef<boolean>(false);

  const currentStepIdx = Math.min(capturedSamples.length, ENROLLMENT_POSES.length - 1);
  const currentPose = ENROLLMENT_POSES[currentStepIdx];
  const knownExplicitTemplates =
    Array.isArray(staff.faceDescriptors) && staff.faceDescriptors.length > 0
      ? staff.faceDescriptors.length
      : null;

  // Stop camera tracks cleanly
  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  // Initialize view/capture mode ONLY when the modal opens/closes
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
        setCapturedSamples([]);
        setMode(staff.faceEnrolled ? 'view' : 'capture');
      }
    } else {
      wasOpenRef.current = false;
      stopCamera();
    }
    return () => {
      isComponentMounted.current = false;
      stopCamera();
    };
  }, [isOpen, stopCamera]);

  // Start webcam and load models when in capture mode
  useEffect(() => {
    if (!isOpen || mode !== 'capture') {
      stopCamera();
      return;
    }

    let isMounted = true;

    async function initCameraAndModels() {
      setIsLoadingModels(true);
      setCameraError(null);

      try {
        await loadFaceRecognitionModels();
        if (!isMounted) return;
        setIsLoadingModels(false);

        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 480 },
            facingMode: 'user',
          },
          audio: false,
        });

        if (!isMounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
          startDetectionLoop();
        }
      } catch (err: any) {
        if (!isMounted) return;
        console.error('[FaceRegistration] Camera or model error:', err);
        setIsLoadingModels(false);
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          setCameraError('Camera access denied. Please allow webcam permissions in your browser.');
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          setCameraError('No camera found on this device. Please connect a webcam.');
        } else {
          setCameraError(err.message || 'Unable to access camera or load face models.');
        }
      }
    }

    initCameraAndModels();

    return () => {
      isMounted = false;
      stopCamera();
    };
  }, [isOpen, mode, stopCamera]);

  // Real-time detection loop (throttled after each inference to keep camera smooth)
  const startDetectionLoop = () => {
    const loop = async () => {
      if (
        !videoRef.current ||
        !streamRef.current ||
        videoRef.current.paused ||
        videoRef.current.ended ||
        !isComponentMounted.current
      ) {
        return;
      }

      try {
        const result: FaceDetectionResult = await detectFaceInVideo(videoRef.current);
        if (isComponentMounted.current) {
          if (result.status === 'OK') {
            const descriptorValid = isValidFaceDescriptor(result.descriptor);
            setDetectionState({
              detected: true,
              isCentered: result.isCentered,
              multipleFaces: false,
              faceCount: result.faceCount,
              score: result.score,
              descriptorLength: result.descriptor.length,
              descriptorValid,
              message: result.qualityMessage,
              descriptor: result.descriptor,
            });
          } else if (result.status === 'MULTIPLE_FACES') {
            setDetectionState({
              detected: false,
              isCentered: false,
              multipleFaces: true,
              faceCount: result.faceCount,
              score: 0,
              descriptorLength: 0,
              descriptorValid: false,
              message: result.qualityMessage,
              descriptor: null,
            });
          } else {
            setDetectionState({
              detected: false,
              isCentered: false,
              multipleFaces: false,
              faceCount: result.faceCount,
              score: result.score,
              descriptorLength: 0,
              descriptorValid: false,
              message: result.qualityMessage || 'No clear face detected.',
              descriptor: null,
            });
          }
        }
      } catch {
        // Frame skipped
      }

      if (isComponentMounted.current && streamRef.current) {
        scanTimerRef.current = window.setTimeout(loop, 140);
      }
    };

    scanTimerRef.current = window.setTimeout(loop, 100);
  };

  const handleCapturePose = async () => {
    if (
      !detectionState.detected ||
      !detectionState.isCentered ||
      detectionState.score < 0.48 ||
      !detectionState.descriptor ||
      detectionState.multipleFaces ||
      !isValidFaceDescriptor(detectionState.descriptor)
    ) {
      const msg =
        detectionState.message ||
        'Wait for a single, centered face inside the green oval before capturing.';
      setSubmitError(msg);
      showToast(msg, 'info');
      return;
    }

    setSubmitError(null);
    const newSample = detectionState.descriptor.map((v) => Number(v.toFixed(6)));

    if (!isValidFaceDescriptor(newSample)) {
      setSubmitError('Extracted descriptor failed 128-D finite validation. Please hold steady and retry.');
      return;
    }

    // Consistency guard across poses: reject if completely different person swaps in mid-capture
    if (capturedSamples.length > 0) {
      const distFromFirst = calculateEuclideanDistance(newSample, capturedSamples[0]);
      if (distFromFirst > 0.62) {
        const msg = `Captured sample differed too much from Step 1 (dist: ${distFromFirst.toFixed(2)}). Keep the same person looking clearly at the camera.`;
        setSubmitError(msg);
        showToast(msg, 'error', 'Pose Verification Failed');
        return;
      }
    }

    const nextSamples =
      capturedSamples.length >= ENROLLMENT_POSES.length
        ? [...capturedSamples.slice(0, ENROLLMENT_POSES.length - 1), newSample]
        : [...capturedSamples, newSample];

    setCapturedSamples(nextSamples);

    if (nextSamples.length < ENROLLMENT_POSES.length) {
      showToast(
        `${currentPose.shortLabel} captured (${nextSamples.length}/${ENROLLMENT_POSES.length}). Next: ${ENROLLMENT_POSES[nextSamples.length].shortLabel}.`,
        'info'
      );
      return;
    }

    // Step 1-4: Validate, save to backend, and verify template retrieval before marking success
    setIsSubmitting(true);
    setSaveStatusMessage('Validating 128-D vectors, saving to database, and verifying retrieval...');
    try {
      const res = await enrollStaffFace(staff.id, nextSamples);
      if (res.success && (res.verifiedCount || 0) >= nextSamples.length) {
        setVerifiedEnrollment({
          templateCount: res.verifiedCount || nextSamples.length,
          branchId: res.branchId || staff.branchId || '',
        });
        setRegistrationSuccess(true);
        setSaveStatusMessage(null);
        stopCamera();
        if (onSuccess) onSuccess();
      } else {
        setSubmitError(
          res.message ||
            'Face enrollment could not be verified on the server. Please check employee status/branch and retry.'
        );
        setSaveStatusMessage(null);
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to save face registration.';
      setSubmitError(msg);
      setSaveStatusMessage(null);
      showToast(msg, 'error');
    } finally {
      if (isComponentMounted.current) {
        setIsSubmitting(false);
      }
    }
  };

  const handleDeleteFace = async () => {
    const confirm = window.confirm(
      `Remove face registration for "${staff.name}" (${staff.id})?\n\nThey will no longer be able to check in via face recognition until re-registered.`
    );
    if (!confirm) return;

    setIsSubmitting(true);
    try {
      const res = await deleteStaffFace(staff.id);
      if (res.success) {
        setCapturedSamples([]);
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
        {/* Top Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <ScanFace className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                Face Registration
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  4-Angle Biometrics
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                {staff.name} &bull; <span className="font-mono">{staff.id}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          {registrationSuccess ? (
            <div className="py-6 text-center space-y-4 animate-in fade-in zoom-in-95 duration-200">
              <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center ring-8 ring-emerald-50">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div>
                <h4 className="text-lg font-bold text-slate-900">Face Enrollment Saved &amp; Verified!</h4>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Biometric templates were saved to the backend and re-verified for attendance recognition.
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
                  <span className="text-slate-500">Enrollment Status</span>
                  <span className="font-bold text-emerald-700">
                    Enrolled &amp; Verified ({verifiedEnrollment?.templateCount || 4} Pose Templates)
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
          ) : mode === 'view' && staff.faceEnrolled ? (
            /* View Enrolled Status Mode */
            <div className="space-y-4">
              <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-emerald-600/20">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-emerald-900">Biometric Profile Registered</span>
                    <span className="text-[10px] font-bold bg-emerald-200/80 text-emerald-800 px-2 py-0.5 rounded-full">
                      {knownExplicitTemplates
                        ? `${knownExplicitTemplates} ${knownExplicitTemplates === 1 ? 'Template' : 'Pose Templates'}`
                        : 'Enrolled Active'}
                    </span>
                  </div>
                  <p className="text-xs text-emerald-700/80 mt-0.5">
                    {knownExplicitTemplates === 1
                      ? 'Legacy single template registered. Re-register with 4 poses for maximum accuracy.'
                      : 'Facial biometrics active in backend for strict attendance verification.'}
                  </p>
                </div>
              </div>

              {knownExplicitTemplates === 1 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Upgrade recommended: click <strong>Re-register (4 Angles)</strong> below to capture front, left, right, and natural samples.
                  </span>
                </div>
              )}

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
                    setCapturedSamples([]);
                    setMode('capture');
                  }}
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Re-register (4 Angles)</span>
                </button>
              </div>
            </div>
          ) : (
            /* Guided 4-Pose Camera Capture Mode */
            <div className="space-y-3.5">
              {/* Step Progress Bar */}
              <div className="grid grid-cols-4 gap-1.5">
                {ENROLLMENT_POSES.map((pose, idx) => {
                  const isDone = idx < capturedSamples.length;
                  const isCurrent = idx === capturedSamples.length;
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

              {/* Current Pose Prompt */}
              <div className="px-3.5 py-2.5 bg-indigo-50/80 border border-indigo-200 rounded-xl flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-indigo-950">{currentPose.title}</p>
                  <p className="text-[11px] text-indigo-700">{currentPose.instruction}</p>
                </div>
                {capturedSamples.length > 0 && !isSubmitting && (
                  <button
                    type="button"
                    onClick={() => {
                      setCapturedSamples([]);
                      setSubmitError(null);
                    }}
                    className="px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 rounded-lg inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    title="Restart 4-step capture"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                )}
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

              {import.meta.env.DEV && (
                <div className="p-2.5 bg-slate-900 text-slate-200 rounded-xl font-mono text-[10px] grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 border border-slate-700">
                  <div>Models: <span className="text-emerald-400">{getModelLoadState().status}</span></div>
                  <div>Camera: <span className="text-emerald-400">{cameraActive ? 'active' : cameraError ? 'error' : 'init'}</span></div>
                  <div>Faces: <span className="text-sky-300">{detectionState.faceCount}</span></div>
                  <div>Score: <span className="text-sky-300">{detectionState.score.toFixed(3)}</span></div>
                  <div>Centered: <span className={detectionState.isCentered ? 'text-emerald-400' : 'text-amber-400'}>{String(detectionState.isCentered)}</span></div>
                  <div>Desc: <span className={detectionState.descriptorValid ? 'text-emerald-400' : 'text-amber-400'}>{detectionState.descriptorLength}D ({detectionState.descriptorValid ? 'valid' : 'invalid'})</span></div>
                  <div className="col-span-2 sm:col-span-3 truncate text-slate-400">
                    Target: {staff.id} &bull; Branch: {staff.branchId || 'NONE'} &bull; Captured: {capturedSamples.length}/4
                  </div>
                </div>
              )}

              {/* Camera Preview Area */}
              <div className="relative w-full aspect-4/3 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 shadow-inner flex items-center justify-center">
                {isLoadingModels && (
                  <div className="absolute inset-0 bg-slate-950/90 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                    <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
                    <p className="text-xs font-medium text-slate-300">Loading facial neural models...</p>
                    <p className="text-[10px] text-slate-500">SSD MobileNet, 68-Landmarks &amp; 128D Embeddings</p>
                  </div>
                )}

                {cameraError ? (
                  <div className="p-6 text-center text-rose-300 space-y-2">
                    <AlertCircle className="w-10 h-10 mx-auto text-rose-400" />
                    <p className="text-xs font-semibold text-white">{cameraError}</p>
                    <p className="text-[11px] text-slate-400">
                      Ensure your browser has webcam access enabled in site settings.
                    </p>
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

                    {/* Oval Face Positioning Guide Overlay */}
                    <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center">
                      <div
                        className={`w-48 h-60 sm:w-56 sm:h-68 rounded-[50%] border-2 transition-all duration-200 ${
                          detectionState.multipleFaces
                            ? 'border-rose-500 ring-4 ring-rose-500/30'
                            : detectionState.detected && detectionState.isCentered
                            ? 'border-emerald-400 ring-4 ring-emerald-500/20 shadow-lg shadow-emerald-500/30'
                            : detectionState.detected
                            ? 'border-amber-400 ring-2 ring-amber-500/20'
                            : 'border-white/40 border-dashed'
                        }`}
                      />
                      <span
                        className={`mt-3 px-3 py-1 rounded-full text-[11px] font-bold backdrop-blur-md transition-colors ${
                          detectionState.multipleFaces
                            ? 'bg-rose-600/90 text-white'
                            : detectionState.detected && detectionState.isCentered
                            ? 'bg-emerald-500/90 text-white ring-1 ring-emerald-400'
                            : detectionState.detected
                            ? 'bg-amber-500/90 text-white'
                            : 'bg-slate-900/80 text-slate-300'
                        }`}
                      >
                        {detectionState.message}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Instructions & Capture Action */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
                <p className="text-[11px] text-slate-500 text-center sm:text-left">
                  Wait for the oval to glow <span className="text-emerald-600 font-semibold">green</span>, then capture each pose.
                </p>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  {staff.faceEnrolled && (
                    <button
                      type="button"
                      onClick={() => {
                        setCapturedSamples([]);
                        setMode('view');
                      }}
                      className="px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCapturePose}
                    disabled={
                      !cameraActive ||
                      !detectionState.detected ||
                      !detectionState.isCentered ||
                      detectionState.score < 0.48 ||
                      !detectionState.descriptor ||
                      !detectionState.descriptorValid ||
                      detectionState.multipleFaces ||
                      isSubmitting
                    }
                    className="flex-1 sm:flex-initial px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Saving 4 Templates...</span>
                      </>
                    ) : (
                      <>
                        <Camera className="w-4 h-4" />
                        <span>
                          {capturedSamples.length < ENROLLMENT_POSES.length - 1
                            ? `Capture ${currentPose.shortLabel} (${capturedSamples.length + 1}/4)`
                            : 'Capture Final & Save (4/4)'}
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
