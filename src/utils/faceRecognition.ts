import * as faceapi from '@vladmandic/face-api';

let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;

/**
 * Loads TinyFaceDetector, FaceLandmark68Tiny, and FaceRecognition models from /models directory.
 * Ensures models are only fetched and initialized once across the app life-cycle.
 */
export async function loadFaceRecognitionModels(): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadingPromise) return modelsLoadingPromise;

  modelsLoadingPromise = (async () => {
    try {
      const MODEL_URL = '/models';
      console.log('[FaceAPI Diagnostics] Initializing face recognition neural models from:', MODEL_URL);

      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);

      modelsLoaded = true;
      console.log('[FaceAPI Diagnostics] ✅ Face recognition models loaded successfully:', {
        tinyFaceDetector: faceapi.nets.tinyFaceDetector.isLoaded,
        faceLandmark68TinyNet: faceapi.nets.faceLandmark68TinyNet.isLoaded,
        faceRecognitionNet: faceapi.nets.faceRecognitionNet.isLoaded,
      });
    } catch (err) {
      modelsLoadingPromise = null;
      console.error('[FaceAPI Diagnostics] ❌ Error loading face models from /models:', err);
      throw new Error('Failed to load local face recognition models.');
    }
  })();

  return modelsLoadingPromise;
}

export function areModelsLoaded(): boolean {
  return modelsLoaded;
}

export interface FaceDetectionResult {
  descriptor: number[];
  detection: faceapi.FaceDetection;
  landmarks: faceapi.FaceLandmarks68;
  isCentered: boolean;
  qualityMessage?: string;
}

/**
 * Detects a single face in a video element with quality checks.
 */
export async function detectFaceInVideo(
  videoElement: HTMLVideoElement
): Promise<FaceDetectionResult | null> {
  if (!modelsLoaded || videoElement.readyState < 2) {
    return null;
  }

  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize: 320,
    scoreThreshold: 0.5,
  });

  const result = await faceapi
    .detectSingleFace(videoElement, options)
    .withFaceLandmarks(true)
    .withFaceDescriptor();

  if (!result) return null;

  const box = result.detection.box;
  const videoWidth = videoElement.videoWidth || 640;
  const videoHeight = videoElement.videoHeight || 480;

  // Check face size: face should occupy at least 10% and at most 90% of frame height
  const heightRatio = box.height / videoHeight;
  const boxCenterX = box.x + box.width / 2;
  const boxCenterY = box.y + box.height / 2;

  // Centering margin: center of face should be within 40% of the video center (forgiving for webcam users)
  const xOffset = Math.abs(boxCenterX - videoWidth / 2) / videoWidth;
  const yOffset = Math.abs(boxCenterY - videoHeight / 2) / videoHeight;

  let isCentered = true;
  let qualityMessage = 'Face detected and aligned';

  if (heightRatio < 0.10) {
    isCentered = false;
    qualityMessage = 'Please move slightly closer to camera';
  } else if (heightRatio > 0.90) {
    isCentered = false;
    qualityMessage = 'Please step slightly back from camera';
  } else if (xOffset > 0.38 || yOffset > 0.38) {
    isCentered = false;
    qualityMessage = 'Please center your face inside the guide';
  }

  return {
    descriptor: Array.from(result.descriptor),
    detection: result.detection,
    landmarks: result.landmarks,
    isCentered,
    qualityMessage,
  };
}

/**
 * Calculates Euclidean distance between two 128-dimensional vectors.
 */
export function calculateEuclideanDistance(desc1: number[], desc2: number[]): number {
  if (!desc1 || !desc2 || desc1.length !== 128 || desc2.length !== 128) return 1.0;
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const diff = desc1[i] - desc2[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export interface MatchCandidate {
  staffId: string;
  name: string;
  distance: number;
  confidencePercent: number;
}

export interface MatchEvaluationResult {
  candidate: MatchCandidate | null;
  bestStaffId?: string;
  bestStaffName?: string;
  bestDistance?: number;
  secondBestStaffId?: string;
  secondBestDistance?: number;
  rejectionReason?: 'NO_ENROLLED_TEMPLATES' | 'DISTANCE_EXCEEDS_THRESHOLD' | 'AMBIGUOUS_MATCH' | 'NONE';
}

/**
 * Calibrated threshold recommendation for FaceRecognitionNet with TinyFaceDetector:
 * Distance between same person live webcam frames: ~0.35 to 0.55
 * Distance between different persons: ~0.80 to 1.40+
 * Recommended balanced threshold: 0.58
 */
export const DEFAULT_MATCH_THRESHOLD = 0.58;

/**
 * Matches a live face descriptor against enrolled templates.
 * Returns best match with complete diagnostic details.
 */
export function evaluateFaceMatch(
  queryDescriptor: number[],
  enrolledStaff: Array<{ id: string; name: string; faceDescriptor: number[] }>,
  threshold: number = DEFAULT_MATCH_THRESHOLD
): MatchEvaluationResult {
  if (!enrolledStaff || enrolledStaff.length === 0) {
    return {
      candidate: null,
      rejectionReason: 'NO_ENROLLED_TEMPLATES',
    };
  }

  const validCandidates = enrolledStaff
    .filter((s) => Array.isArray(s.faceDescriptor) && s.faceDescriptor.length === 128)
    .map((s) => {
      const distance = calculateEuclideanDistance(queryDescriptor, s.faceDescriptor);
      const confidence = Math.max(0, Math.min(100, Math.round((1 - distance / threshold) * 100)));
      return {
        staffId: s.id,
        name: s.name,
        distance,
        confidencePercent: confidence,
      };
    })
    .sort((a, b) => a.distance - b.distance);

  if (validCandidates.length === 0) {
    return {
      candidate: null,
      rejectionReason: 'NO_ENROLLED_TEMPLATES',
    };
  }

  const best = validCandidates[0];
  const secondBest = validCandidates.length > 1 ? validCandidates[1] : undefined;

  // Check if best distance meets threshold
  if (best.distance > threshold) {
    return {
      candidate: null,
      bestStaffId: best.staffId,
      bestStaffName: best.name,
      bestDistance: best.distance,
      secondBestStaffId: secondBest?.staffId,
      secondBestDistance: secondBest?.distance,
      rejectionReason: 'DISTANCE_EXCEEDS_THRESHOLD',
    };
  }

  // Ambiguity check: Only reject if the second candidate is ALSO within threshold and within 0.04 of the best candidate
  if (secondBest && secondBest.distance <= threshold && (secondBest.distance - best.distance) < 0.04) {
    console.warn('[FaceMatch Diagnostics] Ambiguous match between', best.staffId, 'and', secondBest.staffId);
    return {
      candidate: null,
      bestStaffId: best.staffId,
      bestStaffName: best.name,
      bestDistance: best.distance,
      secondBestStaffId: secondBest.staffId,
      secondBestDistance: secondBest.distance,
      rejectionReason: 'AMBIGUOUS_MATCH',
    };
  }

  return {
    candidate: best,
    bestStaffId: best.staffId,
    bestStaffName: best.name,
    bestDistance: best.distance,
    secondBestStaffId: secondBest?.staffId,
    secondBestDistance: secondBest?.distance,
    rejectionReason: 'NONE',
  };
}

export function findBestFaceMatch(
  queryDescriptor: number[],
  enrolledStaff: Array<{ id: string; name: string; faceDescriptor: number[] }>,
  threshold: number = DEFAULT_MATCH_THRESHOLD
): MatchCandidate | null {
  return evaluateFaceMatch(queryDescriptor, enrolledStaff, threshold).candidate;
}
