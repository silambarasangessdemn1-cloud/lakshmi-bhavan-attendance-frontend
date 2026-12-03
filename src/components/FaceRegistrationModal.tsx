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
} from 'lucide-react';
import { StaffMember } from '../types';
import { useStaff } from '../context/StaffContext';
import {
  loadFaceRecognitionModels,
  detectFaceInVideo,
  averageFaceDescriptors,
  isValidFaceDescriptor,
  FaceDetectionResult,
} from '../utils/faceRecognition';
import { StaffAvatar } from './StaffAvatar';

interface FaceRegistrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  staff: StaffMember;
  onSuccess?: () => void;
}

export const FaceRegistrationModal: React.FC<FaceRegistrationModalProps> = ({
  isOpen,
  onClose,
  staff,
  onSuccess,
}) => {
  const { enrollStaffFace, deleteStaffFace, showToast } = useStaff();

  const [mode, setMode] = useState<'view' | 'capture'>('view');
  const [isLoadingModels, setIsLoadingModels] = useState<boolean>(true);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectionState, setDetectionState] = useState<{
    detected: boolean;
    isCentered: boolean;
    message: string;
    descriptor: number[] | null;
  }>({
    detected: false,
    isCentered: false,
    message: 'Aligning camera...',
    descriptor: null,
  });
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [captureProgress, setCaptureProgress] = useState<{ current: number; total: number } | null>(null);
  const [registrationSuccess, setRegistrationSuccess] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const isCapturingBurstRef = useRef<boolean>(false);
  const isComponentMounted = useRef<boolean>(true);

  // Stop camera tracks cleanly
  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    isCapturingBurstRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setCaptureProgress(null);
  }, []);

  // Initialize or reset view mode based on existing enrollment
  useEffect(() => {
    if (isOpen) {
      isComponentMounted.current = true;
      setRegistrationSuccess(false);
      setCameraError(null);
      if (staff.faceEnrolled) {
        setMode('view');
      } else {
        setMode('capture');
      }
    } else {
      stopCamera();
    }
    return () => {
      isComponentMounted.current = false;
      stopCamera();
    };
  }, [isOpen, staff.faceEnrolled, stopCamera]);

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

        // Start webcam stream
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

      if (isCapturingBurstRef.current) {
        scanTimerRef.current = window.setTimeout(loop, 150);
        return;
      }

      try {
        const result: FaceDetectionResult = await detectFaceInVideo(videoRef.current);
        if (isComponentMounted.current && !isCapturingBurstRef.current) {
          if (result.status === 'OK') {
            setDetectionState({
              detected: true,
              isCentered: result.isCentered,
              message: result.qualityMessage,
              descriptor: result.descriptor,
            });
          } else if (result.status === 'MULTIPLE_FACES') {
            setDetectionState({
              detected: false,
              isCentered: false,
              message: result.qualityMessage,
              descriptor: null,
            });
          } else {
            setDetectionState({
              detected: false,
              isCentered: false,
              message: result.qualityMessage || 'No face detected. Please face the camera.',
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

  const handleCaptureAndSave = async () => {
    if (!videoRef.current || !detectionState.descriptor || !detectionState.isCentered) {
      showToast('Please align your face inside the guide before capturing.', 'info');
      return;
    }

    setIsSubmitting(true);
    isCapturingBurstRef.current = true;
    const targetSamples = 5;
    const collectedSamples: number[][] = [];
    if (isValidFaceDescriptor(detectionState.descriptor)) {
      collectedSamples.push(detectionState.descriptor);
    }

    setCaptureProgress({ current: collectedSamples.length, total: targetSamples });
    setDetectionState((prev) => ({
      ...prev,
      message: `Hold still — sampling ${collectedSamples.length}/${targetSamples}...`,
    }));

    try {
      let attempts = 0;
      const maxAttempts = 18;
      while (collectedSamples.length < targetSamples && attempts < maxAttempts && isComponentMounted.current) {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 110));
        if (!videoRef.current || !streamRef.current || !isComponentMounted.current) break;

        const sample = await detectFaceInVideo(videoRef.current);
        if (sample.status === 'MULTIPLE_FACES') {
          showToast('Multiple faces detected. Ensure only one employee is in frame.', 'error');
          isCapturingBurstRef.current = false;
          setCaptureProgress(null);
          setIsSubmitting(false);
          return;
        }
        if (sample.status === 'OK' && sample.isCentered && isValidFaceDescriptor(sample.descriptor)) {
          collectedSamples.push(sample.descriptor);
          if (isComponentMounted.current) {
            setCaptureProgress({ current: collectedSamples.length, total: targetSamples });
            setDetectionState((prev) => ({
              ...prev,
              message: `Hold still — sampling ${collectedSamples.length}/${targetSamples}...`,
            }));
          }
        }
      }

      if (collectedSamples.length < 3) {
        showToast('Could not capture enough steady aligned frames. Hold still in good lighting and try again.', 'error');
        isCapturingBurstRef.current = false;
        setCaptureProgress(null);
        setIsSubmitting(false);
        return;
      }

      const averagedDescriptor = averageFaceDescriptors(collectedSamples);
      if (!isValidFaceDescriptor(averagedDescriptor)) {
        throw new Error('Captured face template failed quality check. Please try again.');
      }

      const res = await enrollStaffFace(staff.id, averagedDescriptor);
      if (res.success) {
        setRegistrationSuccess(true);
        stopCamera();
        if (onSuccess) onSuccess();
        setTimeout(() => {
          onClose();
        }, 1600);
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to save face registration.', 'error');
      isCapturingBurstRef.current = false;
    } finally {
      if (isComponentMounted.current) {
        setCaptureProgress(null);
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
        setMode('capture');
        if (onSuccess) onSuccess();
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
        className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col"
      >
        {/* Top Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <ScanFace className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                Face Registration
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  Biometrics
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
        <div className="p-5 sm:p-6 space-y-4">
          {registrationSuccess ? (
            <div className="py-8 text-center space-y-3 animate-in fade-in zoom-in-95 duration-200">
              <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center ring-8 ring-emerald-50">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <h4 className="text-lg font-bold text-slate-900">Face Enrolled Successfully!</h4>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Biometric descriptor captured and safely attached to {staff.name}. This employee can now mark attendance using the facial scanner.
              </p>
            </div>
          ) : mode === 'view' && staff.faceEnrolled ? (
            /* View Enrolled Status Mode */
            <div className="space-y-5">
              <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-emerald-600/20">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-emerald-900">Biometric Template Registered</span>
                    <span className="text-[10px] font-bold bg-emerald-200/80 text-emerald-800 px-2 py-0.5 rounded-full">
                      Active
                    </span>
                  </div>
                  <p className="text-xs text-emerald-700/80 mt-0.5">
                    128-dimensional biometric facial embedding is verified and active for kiosk attendance.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80">
                <StaffAvatar name={staff.name} photo={staff.photo} size="md" />
                <div className="flex-1 min-w-0 text-xs">
                  <p className="font-bold text-slate-800 truncate">{staff.name}</p>
                  <p className="text-slate-500 font-mono text-[11px]">{staff.id} &bull; {staff.designation}</p>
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
                  onClick={() => setMode('capture')}
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Re-register Face</span>
                </button>
              </div>
            </div>
          ) : (
            /* Live Camera Capture Mode */
            <div className="space-y-4">
              {/* Camera Preview Area */}
              <div className="relative w-full aspect-4/3 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 shadow-inner flex items-center justify-center">
                {isLoadingModels && (
                  <div className="absolute inset-0 bg-slate-950/90 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                    <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
                    <p className="text-xs font-medium text-slate-300">Loading facial neural models...</p>
                    <p className="text-[10px] text-slate-500">Initializing SSD MobileNet, 68-Landmarks &amp; 128D Embeddings</p>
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
                          detectionState.detected && detectionState.isCentered
                            ? 'border-emerald-400 ring-4 ring-emerald-500/20 shadow-lg shadow-emerald-500/30'
                            : detectionState.detected
                            ? 'border-amber-400 ring-2 ring-amber-500/20'
                            : 'border-white/40 border-dashed'
                        }`}
                      />
                      <span
                        className={`mt-3 px-3 py-1 rounded-full text-[11px] font-bold backdrop-blur-md transition-colors ${
                          detectionState.detected && detectionState.isCentered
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
                  Center employee's face until the oval lights up <span className="text-emerald-600 font-semibold">green</span>, then click Capture.
                </p>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  {staff.faceEnrolled && (
                    <button
                      type="button"
                      onClick={() => setMode('view')}
                      className="px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCaptureAndSave}
                    disabled={
                      !cameraActive ||
                      !detectionState.detected ||
                      !detectionState.isCentered ||
                      isSubmitting
                    }
                    className="flex-1 sm:flex-initial px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>
                          {captureProgress
                            ? `Capturing (${captureProgress.current}/${captureProgress.total})...`
                            : 'Enrolling Face...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Camera className="w-4 h-4" />
                        <span>Capture & Register</span>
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
