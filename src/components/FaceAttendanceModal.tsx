import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ScanFace,
  X,
  Camera,
  CheckCircle2,
  AlertCircle,
  Clock,
  Loader2,
  Sliders,
  Sparkles,
  Building2,
  UserCheck,
  UserX,
  ArrowRight,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useStaff } from '../context/StaffContext';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { EnrolledFaceStaff, FaceMarkResult } from '../types';
import {
  loadFaceRecognitionModels,
  getModelLoadState,
  detectFaceInVideo,
  isValidFaceDescriptor,
  evaluateFaceMatch,
  MatchCandidate,
  MatchEvaluationResult,
  DEFAULT_MATCH_THRESHOLD,
} from '../utils/faceRecognition';
import {
  FaceScanPopupState,
  buildAttendanceResultPopup,
  buildAttendanceSaveFailedPopup,
  buildNotMatchedPopup,
} from '../utils/faceAttendanceFeedback';
import { FaceScanResultPopup } from './FaceScanResultPopup';
import { StaffAvatar } from './StaffAvatar';

interface FaceAttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedDate?: string;
  onAttendanceRecordedSuccess?: (popup: FaceScanPopupState) => void;
}

// Synthesizer chime for acoustic feedback
function playChime(success = true) {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    if (success) {
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5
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

export const FaceAttendanceModal: React.FC<FaceAttendanceModalProps> = ({
  isOpen,
  onClose,
  selectedDate,
  onAttendanceRecordedSuccess,
}) => {
  const { recordFaceAttendance, showToast } = useStaff();
  const { activeBranchId, branches, isSuperAdmin } = useAuth();

  // Branch filter state (defaults to active branch from context, or 'all')
  const [selectedBranchId, setSelectedBranchId] = useState<string>(activeBranchId || 'all');

  // Configuration - strict calibrated threshold 0.44
  const [threshold, setThreshold] = useState<number>(DEFAULT_MATCH_THRESHOLD);
  const [attendanceAction, setAttendanceAction] = useState<'auto' | 'check-in' | 'check-out'>('auto');
  const [autoRecord, setAutoRecord] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // States
  const [isLoadingModels, setIsLoadingModels] = useState<boolean>(true);
  const [isLoadingRoster, setIsLoadingRoster] = useState<boolean>(true);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [enrolledRoster, setEnrolledRoster] = useState<EnrolledFaceStaff[]>([]);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Dev-only diagnostic state
  const [testedStaffId, setTestedStaffId] = useState<string>('AUTO');
  const [devDiagnostics, setDevDiagnostics] = useState<{
    modelStatus: string;
    cameraStatus: string;
    facesDetected: number;
    score: number;
    isCentered: boolean;
    enrolledCount: number;
    enrolledVectorCount: number;
    branchId: string;
    testedEmployeeId: string;
    testedEmployeeName: string;
    enrollmentDescriptorInfo: string;
    liveDescriptorInfo: string;
    matchingDistance: string;
    secondSampleDistance: string;
    runnerUpInfo: string;
    thresholdInfo: string;
    decision: 'ACCEPTED' | 'REJECTED' | 'PENDING' | 'IDLE';
    rejectionReason: string;
  }>({
    modelStatus: 'idle',
    cameraStatus: 'initializing',
    facesDetected: 0,
    score: 0,
    isCentered: false,
    enrolledCount: 0,
    enrolledVectorCount: 0,
    branchId: activeBranchId || 'all',
    testedEmployeeId: 'none',
    testedEmployeeName: '—',
    enrollmentDescriptorInfo: 'N/A',
    liveDescriptorInfo: '0 (not captured)',
    matchingDistance: 'N/A',
    secondSampleDistance: 'N/A',
    runnerUpInfo: 'N/A',
    thresholdInfo: String(DEFAULT_MATCH_THRESHOLD),
    decision: 'IDLE',
    rejectionReason: 'WAITING_FOR_FACE',
  });

  // Recognition detection state
  const [detectionFeedback, setDetectionFeedback] = useState<string>('Initializing camera...');
  const [matchedCandidate, setMatchedCandidate] = useState<MatchCandidate | null>(null);
  const [candidateStaff, setCandidateStaff] = useState<EnrolledFaceStaff | null>(null);

  // Confirmation & processing state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [resultPopup, setResultPopup] = useState<FaceScanPopupState | null>(null);

  // Conflict state (if staff was previously marked absent or leave)
  const [conflictPrompt, setConflictPrompt] = useState<{
    staffId: string;
    staffName: string;
    status: string;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const matchHistoryRef = useRef<{ staffId: string; distances: number[] }>({ staffId: '', distances: [] });
  const unmatchedStreakRef = useRef<number>(0);
  const isPausedRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isClosingAfterSuccessRef = useRef<boolean>(false);
  const isComponentMounted = useRef<boolean>(true);
  const lastLogTimeRef = useRef<number>(0);
  const onCloseRef = useRef(onClose);
  const onAttendanceRecordedSuccessRef = useRef(onAttendanceRecordedSuccess);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onAttendanceRecordedSuccessRef.current = onAttendanceRecordedSuccess;
  }, [onAttendanceRecordedSuccess]);

  // Live mutable refs to eliminate stale closure traps inside scanning timer
  const enrolledRosterRef = useRef<EnrolledFaceStaff[]>([]);
  const isLoadingRosterRef = useRef<boolean>(true);
  const thresholdRef = useRef<number>(threshold);
  const testedStaffIdRef = useRef<string>(testedStaffId);
  const autoRecordRef = useRef<boolean>(autoRecord);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const attendanceActionRef = useRef<'auto' | 'check-in' | 'check-out'>(attendanceAction);
  const recordFaceAttendanceRef = useRef(recordFaceAttendance);
  const showToastRef = useRef(showToast);
  const submitFaceAttendanceRef = useRef<(candidate: MatchCandidate, overrideStatus?: boolean) => Promise<void>>(
    async () => {}
  );

  useEffect(() => {
    enrolledRosterRef.current = enrolledRoster;
  }, [enrolledRoster]);

  useEffect(() => {
    thresholdRef.current = threshold;
  }, [threshold]);

  useEffect(() => {
    testedStaffIdRef.current = testedStaffId;
  }, [testedStaffId]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const modelState = getModelLoadState();
    const vecCount = enrolledRoster.reduce(
      (sum, s) =>
        sum +
        (Array.isArray(s.faceDescriptors) && s.faceDescriptors.length > 0
          ? s.faceDescriptors.length
          : s.faceDescriptor
          ? 1
          : 0),
      0
    );
    setDevDiagnostics((prev) => ({
      ...prev,
      modelStatus: modelState.error
        ? `error: ${modelState.error}`
        : `${modelState.status} (SSD:${modelState.ssdMobilenetv1 ? 'Y' : 'N'} LM:${modelState.faceLandmark68Net ? 'Y' : 'N'} Rec:${modelState.faceRecognitionNet ? 'Y' : 'N'})`,
      cameraStatus: cameraError
        ? `error: ${cameraError}`
        : cameraActive
        ? prev.cameraStatus.startsWith('active')
          ? prev.cameraStatus
          : 'active'
        : isLoadingModels
        ? 'waiting for models'
        : 'initializing',
      enrolledCount: enrolledRoster.length,
      enrolledVectorCount: vecCount,
      branchId: selectedBranchId,
      thresholdInfo: `${threshold.toFixed(2)}`,
      rejectionReason: rosterError ? `API_ERROR: ${rosterError}` : prev.rejectionReason,
    }));
  }, [
    isLoadingModels,
    cameraActive,
    cameraError,
    enrolledRoster,
    selectedBranchId,
    threshold,
    rosterError,
  ]);

  useEffect(() => {
    autoRecordRef.current = autoRecord;
  }, [autoRecord]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    attendanceActionRef.current = attendanceAction;
  }, [attendanceAction]);

  useEffect(() => {
    recordFaceAttendanceRef.current = recordFaceAttendance;
  }, [recordFaceAttendance]);

  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  // Stop camera tracks cleanly and detach media stream so browser camera indicator turns off immediately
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
    setCameraActive(false);
  }, []);

  // Fetch enrolled staff templates for selected branch
  const loadRoster = useCallback(async (branchToFetch: string) => {
    setIsLoadingRoster(true);
    setRosterError(null);
    isLoadingRosterRef.current = true;
    try {
      if (import.meta.env.DEV) {
        console.log('[FaceAttendance Diagnostics] Fetching face descriptors for branch:', branchToFetch);
      }
      const data = await api.getStaffFaceDescriptors(branchToFetch);
      if (isComponentMounted.current) {
        enrolledRosterRef.current = data;
        setEnrolledRoster(data);
        if (import.meta.env.DEV) {
          console.log('[FaceAttendance Diagnostics] Retrieved registered employee templates:', {
            branchId: branchToFetch,
            templatesCount: data.length,
            availableStaffIds: data.map((s) => s.id),
          });
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not load face recognition templates for this branch.';
      console.error('[FaceAttendance Diagnostics] Error loading face descriptors:', msg);
      if (isComponentMounted.current) {
        enrolledRosterRef.current = [];
        setEnrolledRoster([]);
        setRosterError(msg);
      }
      showToast(msg, 'error');
    } finally {
      if (isComponentMounted.current) {
        isLoadingRosterRef.current = false;
        setIsLoadingRoster(false);
      }
    }
  }, [showToast]);

  // Handle modal open/close lifecycle
  useEffect(() => {
    if (isOpen) {
      isComponentMounted.current = true;
      isPausedRef.current = false;
      isClosingAfterSuccessRef.current = false;
      setResultPopup(null);
      setConflictPrompt(null);
      setMatchedCandidate(null);
      setCandidateStaff(null);
      matchHistoryRef.current = { staffId: '', distances: [] };
      unmatchedStreakRef.current = 0;

      // Initialize branch selection from active branch
      const initialBranch = activeBranchId || 'all';
      setSelectedBranchId(initialBranch);
      loadRoster(initialBranch);
    } else {
      stopCamera();
    }

    return () => {
      isComponentMounted.current = false;
      stopCamera();
    };
  }, [isOpen, activeBranchId, loadRoster, stopCamera]);

  // Reload roster when branch selector changes
  const handleBranchChange = (newBranchId: string) => {
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    setSelectedBranchId(newBranchId);
    matchHistoryRef.current = { staffId: '', distances: [] };
    unmatchedStreakRef.current = 0;
    isPausedRef.current = false;
    setResultPopup(null);
    setConflictPrompt(null);
    setMatchedCandidate(null);
    setCandidateStaff(null);
    loadRoster(newBranchId);
  };

  // Start webcam and load models
  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;

    async function init() {
      setIsLoadingModels(true);
      setCameraError(null);

      try {
        console.log('[FaceAttendance Diagnostics] Checking/Loading neural models...');
        await loadFaceRecognitionModels();
        if (!isMounted) return;
        setIsLoadingModels(false);
        console.log('[FaceAttendance Diagnostics] ✅ Models verified and ready');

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
          if (!isMounted || !isComponentMounted.current) {
            stopCamera();
            return;
          }
          setCameraActive(true);
          console.log('[FaceAttendance Diagnostics] ✅ Webcam stream started');
          startScanningLoop();
        }
      } catch (err: any) {
        if (!isMounted) return;
        console.error('[FaceAttendance Diagnostics] ❌ Camera access error:', err);
        setIsLoadingModels(false);
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          setCameraError('Camera access was denied. Please allow camera permissions in your browser.');
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          setCameraError('No webcam detected on your device.');
        } else {
          setCameraError(err.message || 'Unable to access camera.');
        }
      }
    }

    init();

    return () => {
      isMounted = false;
      stopCamera();
    };
  }, [isOpen, stopCamera]);

  // Continuous throttled scanning loop (~7 inferences/sec with 3-frame verification)
  const REQUIRED_CONSECUTIVE_FRAMES = 3;
  const REQUIRED_UNMATCHED_FRAMES = 5;
  const POPUP_AUTO_CLOSE_MS = 8000;

  const closeResultPopup = useCallback(() => {
    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (!isComponentMounted.current) return;
    setResultPopup(null);
    matchHistoryRef.current = { staffId: '', distances: [] };
    unmatchedStreakRef.current = 0;
    isPausedRef.current = false;
  }, []);

  const showSingleScanPopup = useCallback(
    (popup: FaceScanPopupState) => {
      if (!isComponentMounted.current) return;
      if (resumeTimerRef.current) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      isPausedRef.current = true;
      matchHistoryRef.current = { staffId: '', distances: [] };
      unmatchedStreakRef.current = 0;
      setResultPopup(popup);

      resumeTimerRef.current = window.setTimeout(() => {
        closeResultPopup();
      }, POPUP_AUTO_CLOSE_MS);
    },
    [closeResultPopup]
  );

  const totalVectorCount = enrolledRoster.reduce(
    (sum, s) =>
      sum +
      (Array.isArray(s.faceDescriptors) && s.faceDescriptors.length > 0
        ? s.faceDescriptors.length
        : s.faceDescriptor
        ? 1
        : 0),
    0
  );

  const selectedBranchRef = useRef<string>(selectedBranchId);
  useEffect(() => {
    selectedBranchRef.current = selectedBranchId;
  }, [selectedBranchId]);

  const startScanningLoop = () => {
    const updateDevDiag = (partial: Partial<typeof devDiagnostics>) => {
      if (!import.meta.env.DEV || !isComponentMounted.current) return;
      const modelState = getModelLoadState();
      const vid = videoRef.current;
      const roster = enrolledRosterRef.current;
      const vecCount = roster.reduce(
        (sum, s) =>
          sum +
          (Array.isArray(s.faceDescriptors) && s.faceDescriptors.length > 0
            ? s.faceDescriptors.length
            : s.faceDescriptor
            ? 1
            : 0),
        0
      );
      setDevDiagnostics((prev) => ({
        ...prev,
        modelStatus: `${modelState.status} (SSD:${modelState.ssdMobilenetv1 ? 'Y' : 'N'} LM:${modelState.faceLandmark68Net ? 'Y' : 'N'} Rec:${modelState.faceRecognitionNet ? 'Y' : 'N'})`,
        cameraStatus:
          vid && streamRef.current
            ? `active (${vid.videoWidth}x${vid.videoHeight})`
            : 'inactive',
        enrolledCount: roster.length,
        enrolledVectorCount: vecCount,
        branchId: selectedBranchRef.current,
        ...partial,
      }));
    };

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

      if (isPausedRef.current) {
        animFrameRef.current = window.setTimeout(loop, 180);
        return;
      }

      try {
        const detection = await detectFaceInVideo(videoRef.current);
        if (
          !isComponentMounted.current ||
          !streamRef.current ||
          isPausedRef.current ||
          isClosingAfterSuccessRef.current
        ) {
          return;
        }
        const liveValid = detection.descriptor.length === 128 && isValidFaceDescriptor(detection.descriptor);
        const liveInfo =
          detection.descriptor.length > 0
            ? `${detection.descriptor.length}D (${liveValid ? 'finite valid' : 'INVALID'})`
            : '0 (none)';

        if (detection.status === 'MULTIPLE_FACES') {
          matchHistoryRef.current = { staffId: '', distances: [] };
          unmatchedStreakRef.current = 0;
          setDetectionFeedback(detection.qualityMessage);
          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: false,
            liveDescriptorInfo: liveInfo,
            decision: 'REJECTED',
            rejectionReason: 'MULTIPLE_FACES',
          });
          animFrameRef.current = window.setTimeout(loop, 150);
          return;
        }

        if (detection.status !== 'OK' || !liveValid) {
          matchHistoryRef.current = { staffId: '', distances: [] };
          unmatchedStreakRef.current = 0;
          setDetectionFeedback(
            detection.status === 'LOW_QUALITY' ? detection.qualityMessage : 'Scanning for face...'
          );
          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            matchingDistance: 'N/A',
            secondSampleDistance: 'N/A',
            decision: 'IDLE',
            rejectionReason: detection.status === 'OK' ? 'INVALID_LIVE_DESCRIPTOR' : detection.status,
          });
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        // Strict scan quality & centering gate: match detectFaceInVideo confidence floor (0.48)
        if (!detection.isCentered || detection.score < 0.48) {
          matchHistoryRef.current = { staffId: '', distances: [] };
          unmatchedStreakRef.current = 0;
          setDetectionFeedback(detection.qualityMessage);
          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            decision: 'REJECTED',
            rejectionReason: !detection.isCentered
              ? `OFF_CENTER_OR_POSE (${detection.qualityMessage})`
              : `LOW_DETECTION_SCORE (${detection.score.toFixed(2)} < 0.48)`,
          });
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        if (isLoadingRosterRef.current) {
          setDetectionFeedback('Loading enrolled face templates...');
          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            decision: 'IDLE',
            rejectionReason: 'LOADING_ROSTER',
          });
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        const currentRoster = enrolledRosterRef.current;

        if (currentRoster.length === 0) {
          setDetectionFeedback('No enrolled faces in selected branch');
          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            testedEmployeeId: 'none',
            testedEmployeeName: '—',
            enrollmentDescriptorInfo: '0 templates',
            matchingDistance: 'N/A',
            secondSampleDistance: 'N/A',
            decision: 'REJECTED',
            rejectionReason: 'NO_ENROLLED_TEMPLATES_IN_BRANCH',
          });
          animFrameRef.current = window.setTimeout(loop, 180);
          return;
        }

        const currentThreshold = thresholdRef.current;
        const evaluation: MatchEvaluationResult = evaluateFaceMatch(
          detection.descriptor,
          currentRoster,
          currentThreshold,
          testedStaffIdRef.current
        );

        const tested = evaluation.testedStaff;
        const enrollInfo = tested
          ? `${tested.descriptorLengths.join('/')}D x ${tested.validTemplateCount}/${tested.rawTemplateCount} (${tested.templatesValid ? 'valid' : 'INVALID'})`
          : 'N/A';

        if (import.meta.env.DEV) {
          const now = Date.now();
          if (now - lastLogTimeRef.current > 750) {
            lastLogTimeRef.current = now;
            console.log('[FaceScan Diagnostics]', {
              modelLoaded: getModelLoadState().status,
              selectedBranchId: selectedBranchRef.current,
              score: Number(detection.score.toFixed(3)),
              heightRatio: Number(detection.heightRatio.toFixed(3)),
              isCentered: detection.isCentered,
              liveDescriptorLength: detection.descriptor.length,
              enrolledStaffCount: currentRoster.length,
              threshold: currentThreshold,
              effectiveThreshold: evaluation.effectiveThreshold ?? currentThreshold,
              testedStaffId: tested?.staffId || 'none',
              testedDistance: tested?.distance !== undefined ? Number(tested.distance.toFixed(4)) : 'N/A',
              bestStaffId: evaluation.bestStaffId || 'none',
              bestDistance: evaluation.bestDistance !== undefined ? Number(evaluation.bestDistance.toFixed(4)) : 'N/A',
              secondSampleDistance:
                evaluation.secondSampleDistance !== undefined
                  ? Number(evaluation.secondSampleDistance.toFixed(4))
                  : 'N/A',
              secondBestStaffId: evaluation.secondBestStaffId || 'none',
              secondBestDistance:
                evaluation.secondBestDistance !== undefined
                  ? Number(evaluation.secondBestDistance.toFixed(4))
                  : 'N/A',
              marginToSecondBest:
                evaluation.marginToSecondBest !== undefined
                  ? Number(evaluation.marginToSecondBest.toFixed(4))
                  : 'N/A',
              rejectionReason: evaluation.rejectionReason,
              streakCount: matchHistoryRef.current.distances.length,
            });
          }
        }

        if (evaluation.candidate) {
          const match = evaluation.candidate;
          unmatchedStreakRef.current = 0;

          if (matchHistoryRef.current.staffId === match.staffId) {
            matchHistoryRef.current.distances.push(match.distance);
          } else {
            // Identity changed — strict reset
            matchHistoryRef.current = { staffId: match.staffId, distances: [match.distance] };
          }

          const streak = matchHistoryRef.current.distances.length;
          setDetectionFeedback(
            `Verifying ${match.name} (${streak}/${REQUIRED_CONSECUTIVE_FRAMES} · dist: ${match.distance.toFixed(2)})...`
          );

          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            testedEmployeeId: tested?.staffId || match.staffId,
            testedEmployeeName: tested?.staffName || match.name,
            enrollmentDescriptorInfo: enrollInfo,
            matchingDistance:
              tested?.distance !== undefined ? tested.distance.toFixed(4) : match.distance.toFixed(4),
            secondSampleDistance:
              tested?.secondSampleDistance !== undefined ? tested.secondSampleDistance.toFixed(4) : 'N/A',
            runnerUpInfo: evaluation.secondBestStaffId
              ? `${evaluation.secondBestStaffId}: ${evaluation.secondBestDistance?.toFixed(4)} (margin ${evaluation.marginToSecondBest?.toFixed(4)})`
              : 'none',
            thresholdInfo: `${currentThreshold.toFixed(2)} (eff: ${(evaluation.effectiveThreshold ?? currentThreshold).toFixed(2)})`,
            decision: streak >= REQUIRED_CONSECUTIVE_FRAMES ? 'ACCEPTED' : 'PENDING',
            rejectionReason:
              streak >= REQUIRED_CONSECUTIVE_FRAMES
                ? 'NONE'
                : `VERIFYING_STREAK_${streak}_OF_${REQUIRED_CONSECUTIVE_FRAMES}`,
          });

          if (streak >= REQUIRED_CONSECUTIVE_FRAMES) {
            const distances = matchHistoryRef.current.distances;
            const meanDist = distances.reduce((a, b) => a + b, 0) / distances.length;
            const spread = Math.max(...distances) - Math.min(...distances);

            // Stability check across all 3 frames
            if (meanDist > currentThreshold || spread > 0.14) {
              if (import.meta.env.DEV) {
                console.warn('[FaceAttendance Diagnostics] Unstable frame match rejected:', {
                  staffId: match.staffId,
                  meanDist: Number(meanDist.toFixed(4)),
                  spread: Number(spread.toFixed(4)),
                });
              }
              matchHistoryRef.current = { staffId: '', distances: [] };
              setDetectionFeedback('No Face Match — Unstable scan, hold still');
              updateDevDiag({
                decision: 'REJECTED',
                rejectionReason: `UNSTABLE_MULTI_FRAME (mean=${meanDist.toFixed(3)}, spread=${spread.toFixed(3)})`,
              });
            } else {
              const verifiedMatch: MatchCandidate = {
                ...match,
                distance: meanDist,
              };

              if (import.meta.env.DEV) {
                console.log('[FaceAttendance Diagnostics] 3-Frame Biometric Match Verified:', {
                  staffId: verifiedMatch.staffId,
                  name: verifiedMatch.name,
                  meanDistance: Number(meanDist.toFixed(4)),
                  spread: Number(spread.toFixed(4)),
                  confidencePercent: verifiedMatch.confidencePercent,
                });
              }

              const foundStaff = currentRoster.find((s) => s.id === verifiedMatch.staffId) || null;
              isPausedRef.current = true;
              setMatchedCandidate(verifiedMatch);
              setCandidateStaff(foundStaff);

              if (autoRecordRef.current) {
                setDetectionFeedback(`Verified ${verifiedMatch.name} — Recording attendance...`);
                void submitFaceAttendanceRef.current(verifiedMatch, false);
              } else {
                setDetectionFeedback(`Verified ${verifiedMatch.name} — Confirm below`);
                if (soundEnabledRef.current) playChime(true);
              }
            }
          }
        } else {
          // Strict rejection: reset consecutive counter immediately on ANY non-match frame
          matchHistoryRef.current = { staffId: '', distances: [] };
          unmatchedStreakRef.current += 1;

          updateDevDiag({
            facesDetected: detection.faceCount,
            score: detection.score,
            isCentered: detection.isCentered,
            liveDescriptorInfo: liveInfo,
            testedEmployeeId: tested?.staffId || evaluation.bestStaffId || 'none',
            testedEmployeeName: tested?.staffName || evaluation.bestStaffName || '—',
            enrollmentDescriptorInfo: enrollInfo,
            matchingDistance:
              tested?.distance !== undefined
                ? tested.distance.toFixed(4)
                : evaluation.bestDistance !== undefined
                ? evaluation.bestDistance.toFixed(4)
                : 'N/A',
            secondSampleDistance:
              tested?.secondSampleDistance !== undefined
                ? tested.secondSampleDistance.toFixed(4)
                : evaluation.secondSampleDistance !== undefined
                ? evaluation.secondSampleDistance.toFixed(4)
                : 'N/A',
            runnerUpInfo: evaluation.secondBestStaffId
              ? `${evaluation.secondBestStaffId}: ${evaluation.secondBestDistance?.toFixed(4)} (margin ${evaluation.marginToSecondBest?.toFixed(4)})`
              : 'none',
            thresholdInfo: `${currentThreshold.toFixed(2)} (eff: ${(evaluation.effectiveThreshold ?? currentThreshold).toFixed(2)})`,
            decision: 'REJECTED',
            rejectionReason: evaluation.rejectionReason,
          });

          setDetectionFeedback('No Face Match — Evaluating...');

          // Show ONE clear Face Not Matched popup per scan attempt after consecutive rejected centered frames
          if (unmatchedStreakRef.current >= REQUIRED_UNMATCHED_FRAMES) {
            if (soundEnabledRef.current) playChime(false);
            showSingleScanPopup(buildNotMatchedPopup());
          }
        }
      } catch {
        matchHistoryRef.current = { staffId: '', distances: [] };
      }

      if (isComponentMounted.current && streamRef.current) {
        animFrameRef.current = window.setTimeout(loop, 140);
      }
    };

    animFrameRef.current = window.setTimeout(loop, 100);
  };

  // Submit attendance to backend (auto-triggered on face match, or manually on conflict override)
  const submitFaceAttendance = useCallback(async (candidate: MatchCandidate, overrideStatus = false) => {
    if (isSubmittingRef.current || isClosingAfterSuccessRef.current) return;

    isSubmittingRef.current = true;
    setIsProcessing(true);

    if (resumeTimerRef.current) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }

    try {
      const res: FaceMarkResult = await recordFaceAttendanceRef.current(
        candidate.staffId,
        attendanceActionRef.current,
        overrideStatus
      );

      if (!isComponentMounted.current) return;

      if (res.conflict) {
        setConflictPrompt({
          staffId: candidate.staffId,
          staffName: candidate.name,
          status: res.currentStatus || 'absent',
        });
        if (soundEnabledRef.current) playChime(false);
        return;
      }

      const popup = buildAttendanceResultPopup(res, {
        staffId: candidate.staffId,
        name: candidate.name,
      });

      // Only after backend confirms attendance was saved (check-in or check-out):
      // stop all camera tracks immediately, close scanner modal, and keep success popup visible in parent
      if (popup.kind === 'match_success') {
        isClosingAfterSuccessRef.current = true;
        isPausedRef.current = true;
        matchHistoryRef.current = { staffId: '', distances: [] };
        unmatchedStreakRef.current = 0;
        setMatchedCandidate(null);
        setCandidateStaff(null);
        setConflictPrompt(null);

        if (soundEnabledRef.current) playChime(true);
        stopCamera();

        if (onAttendanceRecordedSuccessRef.current) {
          onAttendanceRecordedSuccessRef.current(popup);
        } else {
          setResultPopup(popup);
          onCloseRef.current();
        }
        return;
      }

      if (popup.kind === 'already_completed') {
        if (soundEnabledRef.current) playChime(true);
      } else {
        if (soundEnabledRef.current) playChime(false);
      }

      // Non-success outcomes keep scanner modal open so user can review or retry
      setMatchedCandidate(null);
      setCandidateStaff(null);
      setConflictPrompt(null);
      showSingleScanPopup(popup);
    } catch (err: any) {
      if (!isComponentMounted.current) return;
      if (soundEnabledRef.current) playChime(false);
      setMatchedCandidate(null);
      setCandidateStaff(null);
      setConflictPrompt(null);
      showSingleScanPopup(
        buildAttendanceSaveFailedPopup(
          { staffId: candidate.staffId, name: candidate.name },
          err?.message || 'Network or server error while saving attendance.'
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
  }, [showSingleScanPopup, stopCamera]);

  useEffect(() => {
    submitFaceAttendanceRef.current = submitFaceAttendance;
  }, [submitFaceAttendance]);

  const handleConfirmAttendance = async (overrideStatus = false) => {
    if (!matchedCandidate) return;
    await submitFaceAttendance(matchedCandidate, overrideStatus);
  };

  // Resume scanning without recording
  const handleCancelMatch = () => {
    setMatchedCandidate(null);
    setCandidateStaff(null);
    setConflictPrompt(null);
    matchHistoryRef.current = { staffId: '', distances: [] };
    isPausedRef.current = false;
  };

  if (!isOpen) return null;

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
        {/* Top Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center">
              <ScanFace className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white">Face Recognition Attendance</h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                  Live Scanner
                </span>
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400">
                <Building2 className="w-3.5 h-3.5 text-slate-500" />
                {isSuperAdmin && branches.length > 0 ? (
                  <select
                    value={selectedBranchId}
                    onChange={(e) => handleBranchChange(e.target.value)}
                    className="bg-slate-800 border border-slate-700 text-emerald-300 font-bold text-xs rounded-md px-1.5 py-0.5 focus:outline-hidden cursor-pointer"
                    title="Switch Branch Roster"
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
                  {enrolledRoster.length} staff ({totalVectorCount} {totalVectorCount === 1 ? 'vector' : 'vectors'})
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
              title={soundEnabled ? 'Mute Chime' : 'Enable Chime'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
              title="Close Scanner"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Toolbar: Mode & Sensitivity */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider">Mode:</span>
            <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 border border-slate-200">
              <button
                type="button"
                onClick={() => setAttendanceAction('auto')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                  attendanceAction === 'auto'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Smart Auto
              </button>
              <button
                type="button"
                onClick={() => setAttendanceAction('check-in')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                  attendanceAction === 'check-in'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                In Only
              </button>
              <button
                type="button"
                onClick={() => setAttendanceAction('check-out')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                  attendanceAction === 'check-out'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Out Only
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setAutoRecord((prev) => !prev)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                autoRecord
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
              title={
                autoRecord
                  ? 'Auto-records attendance after 3 stable matching frames'
                  : 'Requires manual confirmation button before recording'
              }
            >
              {autoRecord ? 'Auto-Mark: ON' : 'Confirm First'}
            </button>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 font-semibold text-[11px]">Sensitivity:</span>
              <select
                value={threshold}
                onChange={(e) => {
                  setThreshold(Number(e.target.value));
                  matchHistoryRef.current = { staffId: '', distances: [] };
                }}
                className="bg-white border border-slate-200 rounded-lg px-2 py-0.5 text-xs text-slate-700 font-mono shadow-2xs focus:outline-hidden cursor-pointer"
              >
                <option value={0.45}>Strict (0.45)</option>
                <option value={0.50}>Balanced (0.50 - Recommended)</option>
                <option value={0.54}>Lenient (0.54)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Modal Center Body */}
        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto relative">
          {/* Conflict Confirmation Alert (if marked absent/leave) */}
          {conflictPrompt && (
            <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl space-y-3 animate-in fade-in">
              <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
                <AlertCircle className="w-5 h-5 text-amber-600" />
                <span>Attendance Conflict Detected</span>
              </div>
              <p className="text-xs text-amber-800">
                <strong>{conflictPrompt.staffName}</strong> was previously recorded as{' '}
                <span className="font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-amber-200/80">
                  {conflictPrompt.status}
                </span>{' '}
                for today. Do you wish to overwrite this record to <strong>Present</strong>?
              </p>
              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleCancelMatch}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Keep {conflictPrompt.status.toUpperCase()}
                </button>
                <button
                  type="button"
                  onClick={() => handleConfirmAttendance(true)}
                  disabled={isProcessing}
                  className="px-4 py-1.5 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Overwrite to Present</span>
                </button>
              </div>
            </div>
          )}

          {/* Candidate Matched Confirmation / Auto-Recording Panel */}
          {matchedCandidate && candidateStaff && !conflictPrompt && !resultPopup && (
            <div className="p-4 sm:p-5 bg-gradient-to-r from-emerald-50 via-teal-50 to-white border-2 border-emerald-400/80 rounded-2xl shadow-md space-y-3 animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 bg-emerald-100/90 px-2.5 py-0.5 rounded-full border border-emerald-200 inline-flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-emerald-600" />
                  <span>{REQUIRED_CONSECUTIVE_FRAMES}-Frame Verified ({matchedCandidate.confidencePercent}% Similarity)</span>
                </span>
                <span className="text-xs font-mono text-slate-500">
                  mean dist: {matchedCandidate.distance.toFixed(3)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <StaffAvatar name={candidateStaff.name} photo={candidateStaff.photo} size="lg" />
                  <div className="flex-1 min-w-0">
                    <h3 className="text-base font-bold text-slate-900 truncate">{candidateStaff.name}</h3>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">
                      ID: {candidateStaff.id}
                    </p>
                  </div>
                </div>

                {autoRecord || isProcessing ? (
                  <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold shrink-0 shadow-xs">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Recording Attendance...</span>
                  </div>
                ) : null}
              </div>

              {!autoRecord && !isProcessing && (
                <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-emerald-100">
                  <button
                    type="button"
                    onClick={handleCancelMatch}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                  >
                    Not Them (Cancel)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirmAttendance(false)}
                    className="px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 rounded-xl shadow-md shadow-emerald-700/20 transition-all inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Confirm &amp; Record Attendance</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Camera Viewport Area */}
          <div className="relative w-full aspect-16/10 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 shadow-inner flex items-center justify-center">
            {isLoadingModels && (
              <div className="absolute inset-0 bg-slate-950/95 z-20 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
                <p className="text-xs font-semibold text-slate-200">Loading face recognition neural network...</p>
                <p className="text-[10px] text-slate-500">SSD MobileNet, 68-Landmarks &amp; 128D Embeddings from /models</p>
              </div>
            )}

            {cameraError ? (
              <div className="p-6 text-center text-rose-300 space-y-2">
                <AlertCircle className="w-10 h-10 mx-auto text-rose-400" />
                <p className="text-xs font-semibold text-white">{cameraError}</p>
                <p className="text-[11px] text-slate-400">
                  Please enable camera permission in your browser or connect a webcam.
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

                {/* Oval Targeting Reticle */}
                <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center">
                  <div
                    className={`w-44 h-56 sm:w-52 sm:h-64 rounded-[50%] border-2 transition-all duration-150 ${
                      matchedCandidate
                        ? 'border-emerald-400 ring-4 ring-emerald-500/30'
                        : isPausedRef.current
                        ? 'border-slate-500/50'
                        : 'border-white/50 border-dashed animate-pulse'
                    }`}
                  />
                  <span className="mt-2.5 px-3 py-1 rounded-full text-[11px] font-bold bg-slate-900/80 text-white backdrop-blur-md shadow-sm">
                    {detectionFeedback}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* API Error notice if roster fetch failed */}
          {rosterError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="truncate">
                  Failed to fetch enrolled templates: <strong>{rosterError}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => loadRoster(selectedBranchId)}
                className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-[11px] shrink-0 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            </div>
          )}

          {/* Development-only Live Biometric Diagnostic Panel */}
          {import.meta.env.DEV && (
            <div className="p-3 bg-slate-950 text-slate-200 rounded-2xl border border-slate-800 font-mono text-[10px] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                <span className="text-indigo-300 font-bold uppercase tracking-wider">
                  DEV DIAGNOSTICS (NO RAW BIOMETRICS LOGGED)
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Test Employee:</span>
                  <select
                    value={testedStaffId}
                    onChange={(e) => setTestedStaffId(e.target.value)}
                    className="bg-slate-900 border border-slate-700 text-emerald-300 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                  >
                    <option value="AUTO">AUTO (Best Candidate)</option>
                    {enrolledRoster.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                <div>Models: <span className="text-emerald-400">{devDiagnostics.modelStatus}</span></div>
                <div>Camera: <span className="text-emerald-400">{devDiagnostics.cameraStatus}</span></div>
                <div>Faces Detected: <span className="text-sky-300">{devDiagnostics.facesDetected} (score {devDiagnostics.score.toFixed(3)}, centered={String(devDiagnostics.isCentered)})</span></div>
                <div>Templates Retrieved: <span className="text-sky-300">{devDiagnostics.enrolledCount} staff ({devDiagnostics.enrolledVectorCount} vectors)</span></div>
                <div>Selected Branch ID: <span className="text-amber-300">{devDiagnostics.branchId}</span></div>
                <div>Tested Staff ID: <span className="text-amber-300">{devDiagnostics.testedEmployeeId} ({devDiagnostics.testedEmployeeName})</span></div>
                <div>Enrolled Desc: <span className="text-emerald-300">{devDiagnostics.enrollmentDescriptorInfo}</span></div>
                <div>Live Desc: <span className="text-emerald-300">{devDiagnostics.liveDescriptorInfo}</span></div>
                <div>Match Distance: <span className="text-white font-bold">{devDiagnostics.matchingDistance}</span> <span className="text-slate-400">(2nd pose: {devDiagnostics.secondSampleDistance})</span></div>
                <div>Threshold: <span className="text-slate-300">{devDiagnostics.thresholdInfo}</span></div>
                <div>Runner-up: <span className="text-slate-400">{devDiagnostics.runnerUpInfo}</span></div>
                <div>
                  Decision:{' '}
                  <span
                    className={
                      devDiagnostics.decision === 'ACCEPTED'
                        ? 'text-emerald-400 font-bold'
                        : devDiagnostics.decision === 'REJECTED'
                        ? 'text-rose-400 font-bold'
                        : 'text-amber-300 font-bold'
                    }
                  >
                    {devDiagnostics.decision}
                  </span>{' '}
                  <span className="text-rose-300">[{devDiagnostics.rejectionReason}]</span>
                </div>
              </div>
            </div>
          )}

          {/* Helper notice at bottom */}
          {!rosterError && enrolledRoster.length === 0 && !isLoadingRoster && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                No registered faces found in this branch roster. Use the branch selector above to switch to <strong>All Branches</strong> or register employee faces in Staff Directory.
              </span>
            </div>
          )}
        </div>

        {/* Dedicated Scan Result Popup Overlay for in-scanner retry / duplicate / save-error outcomes */}
        {resultPopup && (
          <FaceScanResultPopup
            popup={resultPopup}
            onClose={closeResultPopup}
            footerNote={`Closes automatically in ${Math.round(POPUP_AUTO_CLOSE_MS / 1000)}s · Scanner paused while viewing`}
          />
        )}
      </div>
    </div>
  );
};
