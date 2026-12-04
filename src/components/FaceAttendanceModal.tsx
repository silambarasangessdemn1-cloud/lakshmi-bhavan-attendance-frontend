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
  detectFaceInVideo,
  evaluateFaceMatch,
  MatchCandidate,
  MatchEvaluationResult,
  DEFAULT_MATCH_THRESHOLD,
} from '../utils/faceRecognition';
import { StaffAvatar } from './StaffAvatar';

interface FaceAttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedDate?: string;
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
  const [enrolledRoster, setEnrolledRoster] = useState<EnrolledFaceStaff[]>([]);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Recognition detection state
  const [detectionFeedback, setDetectionFeedback] = useState<string>('Initializing camera...');
  const [matchedCandidate, setMatchedCandidate] = useState<MatchCandidate | null>(null);
  const [candidateStaff, setCandidateStaff] = useState<EnrolledFaceStaff | null>(null);

  // Confirmation & processing state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [resultMessage, setResultMessage] = useState<{
    type: 'success' | 'warning' | 'info';
    title: string;
    description: string;
  } | null>(null);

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
  const isPausedRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isComponentMounted = useRef<boolean>(true);
  const lastLogTimeRef = useRef<number>(0);

  // Live mutable refs to eliminate stale closure traps inside scanning timer
  const enrolledRosterRef = useRef<EnrolledFaceStaff[]>([]);
  const isLoadingRosterRef = useRef<boolean>(true);
  const thresholdRef = useRef<number>(threshold);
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

  // Stop camera tracks cleanly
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
    setCameraActive(false);
  }, []);

  // Fetch enrolled staff templates for selected branch
  const loadRoster = useCallback(async (branchToFetch: string) => {
    setIsLoadingRoster(true);
    isLoadingRosterRef.current = true;
    try {
      console.log('[FaceAttendance Diagnostics] Fetching face descriptors for branch:', branchToFetch);
      const data = await api.getStaffFaceDescriptors(branchToFetch);
      if (isComponentMounted.current) {
        enrolledRosterRef.current = data;
        setEnrolledRoster(data);
        console.log('[FaceAttendance Diagnostics] Retrieved registered employee templates:', {
          branchId: branchToFetch,
          templatesCount: data.length,
          availableStaffIds: data.map((s) => s.id),
        });
      }
    } catch (err: any) {
      console.error('[FaceAttendance Diagnostics] ❌ Error loading face descriptors:', err);
      showToast('Could not load face recognition templates for this branch.', 'error');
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
      setResultMessage(null);
      setConflictPrompt(null);
      setMatchedCandidate(null);
      setCandidateStaff(null);
      matchHistoryRef.current = { staffId: '', distances: [] };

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
    isPausedRef.current = false;
    setResultMessage(null);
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

  const startScanningLoop = () => {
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

        if (detection.status === 'MULTIPLE_FACES') {
          matchHistoryRef.current = { staffId: '', distances: [] };
          setDetectionFeedback(detection.qualityMessage);
          animFrameRef.current = window.setTimeout(loop, 150);
          return;
        }

        if (detection.status !== 'OK' || detection.descriptor.length !== 128) {
          matchHistoryRef.current = { staffId: '', distances: [] };
          setDetectionFeedback(
            detection.status === 'LOW_QUALITY' ? detection.qualityMessage : 'Scanning for face...'
          );
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        // Strict scan quality & centering gate: never match off-center, tilted, or distant faces
        if (!detection.isCentered || detection.score < 0.50) {
          matchHistoryRef.current = { staffId: '', distances: [] };
          setDetectionFeedback(detection.qualityMessage);
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        if (isLoadingRosterRef.current) {
          setDetectionFeedback('Loading enrolled face templates...');
          animFrameRef.current = window.setTimeout(loop, 140);
          return;
        }

        const currentRoster = enrolledRosterRef.current;

        if (currentRoster.length === 0) {
          setDetectionFeedback('No enrolled faces in selected branch');
          animFrameRef.current = window.setTimeout(loop, 180);
          return;
        }

        const currentThreshold = thresholdRef.current;
        const evaluation: MatchEvaluationResult = evaluateFaceMatch(
          detection.descriptor,
          currentRoster,
          currentThreshold
        );

        const now = Date.now();
        if (now - lastLogTimeRef.current > 750) {
          lastLogTimeRef.current = now;
          console.log('[FaceScan Diagnostics]', {
            webcamDetection: true,
            score: Number(detection.score.toFixed(3)),
            heightRatio: Number(detection.heightRatio.toFixed(3)),
            isCentered: detection.isCentered,
            descriptorLength: detection.descriptor.length,
            templatesCount: currentRoster.length,
            threshold: currentThreshold,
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

        if (evaluation.candidate) {
          const match = evaluation.candidate;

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

          if (streak >= REQUIRED_CONSECUTIVE_FRAMES) {
            const distances = matchHistoryRef.current.distances;
            const meanDist = distances.reduce((a, b) => a + b, 0) / distances.length;
            const spread = Math.max(...distances) - Math.min(...distances);

            // Stability check across all 3 frames
            if (meanDist > currentThreshold || spread > 0.14) {
              console.warn('[FaceAttendance Diagnostics] ⚠️ Unstable frame match rejected:', {
                staffId: match.staffId,
                meanDist: Number(meanDist.toFixed(4)),
                spread: Number(spread.toFixed(4)),
              });
              matchHistoryRef.current = { staffId: '', distances: [] };
              setDetectionFeedback('No Face Match — Unstable scan, hold still');
            } else {
              const verifiedMatch: MatchCandidate = {
                ...match,
                distance: meanDist,
              };

              console.log('[FaceAttendance Diagnostics] ✅ 3-Frame Biometric Match Verified:', {
                staffId: verifiedMatch.staffId,
                name: verifiedMatch.name,
                meanDistance: Number(meanDist.toFixed(4)),
                spread: Number(spread.toFixed(4)),
                confidencePercent: verifiedMatch.confidencePercent,
              });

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

          if (evaluation.rejectionReason === 'AMBIGUOUS_MATCH') {
            setDetectionFeedback(
              `No Face Match — Ambiguous (${evaluation.bestStaffName} vs ${evaluation.secondBestStaffId})`
            );
          } else if (evaluation.rejectionReason === 'MULTI_SAMPLE_MISMATCH') {
            setDetectionFeedback(
              `No Face Match — Angle mismatch (${evaluation.bestStaffName}: ${evaluation.bestDistance?.toFixed(2)}, 2nd: ${evaluation.secondSampleDistance?.toFixed(2)})`
            );
          } else if (evaluation.bestDistance !== undefined && evaluation.bestDistance < 0.70) {
            setDetectionFeedback(
              `No Face Match (${evaluation.bestStaffName}: ${evaluation.bestDistance.toFixed(2)} > max ${currentThreshold})`
            );
          } else {
            setDetectionFeedback('No Face Match — Face not registered');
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
    if (isSubmittingRef.current) return;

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

      if (res.duplicateBlocked) {
        setResultMessage({
          type: 'warning',
          title: 'Duplicate Scan Blocked',
          description: res.message || 'Check-in was recorded just now. Please wait before checking out.',
        });
        if (soundEnabledRef.current) playChime(false);
      } else if (res.alreadyCompleted) {
        setResultMessage({
          type: 'info',
          title: 'Attendance Completed Today',
          description: res.message || `Today's attendance for ${candidate.name} is already finished.`,
        });
        if (soundEnabledRef.current) playChime(true);
      } else if (res.success) {
        const actionLabel = res.actionTaken === 'check-out' ? 'Check-Out' : 'Check-In';
        setResultMessage({
          type: 'success',
          title: `${actionLabel} Verified!`,
          description: res.message || `${candidate.name} successfully recorded via face recognition.`,
        });
        if (soundEnabledRef.current) playChime(true);
      } else {
        setResultMessage({
          type: 'warning',
          title: 'Could Not Record',
          description: res.message || 'An error occurred while logging attendance.',
        });
        if (soundEnabledRef.current) playChime(false);
      }

      // Clear candidate state
      setMatchedCandidate(null);
      setCandidateStaff(null);
      setConflictPrompt(null);

      // Auto-resume scanner after 3 seconds cooldown
      resumeTimerRef.current = window.setTimeout(() => {
        if (isComponentMounted.current) {
          setResultMessage(null);
          matchHistoryRef.current = { staffId: '', distances: [] };
          isPausedRef.current = false;
        }
      }, 3000);
    } catch (err: any) {
      if (!isComponentMounted.current) return;
      showToastRef.current(err.message || 'Network error recording attendance', 'error');
      if (soundEnabledRef.current) playChime(false);
      isPausedRef.current = false;
      matchHistoryRef.current = { staffId: '', distances: [] };
      setMatchedCandidate(null);
      setCandidateStaff(null);
    } finally {
      isSubmittingRef.current = false;
      if (isComponentMounted.current) {
        setIsProcessing(false);
      }
    }
  }, []);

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
                  {enrolledRoster.length} face {enrolledRoster.length === 1 ? 'template' : 'templates'} loaded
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
                  ? 'Auto-records attendance after 4 stable matching frames'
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
        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          {/* Result Banner (Cooldown Notice) */}
          {resultMessage && (
            <div
              className={`p-4 rounded-2xl border flex items-start gap-3.5 animate-in fade-in duration-200 ${
                resultMessage.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : resultMessage.type === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-blue-50 border-blue-200 text-blue-900'
              }`}
            >
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  resultMessage.type === 'success'
                    ? 'bg-emerald-600 text-white'
                    : resultMessage.type === 'warning'
                    ? 'bg-amber-500 text-white'
                    : 'bg-blue-600 text-white'
                }`}
              >
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="text-sm font-bold">{resultMessage.title}</h4>
                <p className="text-xs mt-0.5 opacity-90">{resultMessage.description}</p>
                <p className="text-[10px] text-slate-400 mt-1">Resuming camera scanner automatically...</p>
              </div>
            </div>
          )}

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
          {matchedCandidate && candidateStaff && !conflictPrompt && !resultMessage && (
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

          {/* Helper notice at bottom */}
          {enrolledRoster.length === 0 && !isLoadingRoster && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                No registered faces found in this branch roster. Use the branch selector above to switch to <strong>All Branches</strong> or register employee faces in Staff Directory.
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
