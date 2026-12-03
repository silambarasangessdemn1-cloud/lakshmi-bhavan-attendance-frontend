import * as faceapi from '@vladmandic/face-api';

let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;

/**
 * Loads high-accuracy face recognition models from local /models directory:
 * - SsdMobilenetv1: accurate face bounding-box localization under varied indoor lighting
 * - FaceLandmark68Net: full 68-point facial landmark alignment (superior crop alignment vs tiny net)
 * - FaceRecognitionNet: ResNet-34 128-dimensional biometric embedding extractor
 */
export async function loadFaceRecognitionModels(): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadingPromise) return modelsLoadingPromise;

  modelsLoadingPromise = (async () => {
    try {
      const MODEL_URL = '/models';
      console.log('[FaceAPI Diagnostics] Loading high-accuracy neural models from:', MODEL_URL);

      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);

      modelsLoaded = true;
      console.log('[FaceAPI Diagnostics] ✅ High-accuracy face models loaded:', {
        ssdMobilenetv1: faceapi.nets.ssdMobilenetv1.isLoaded,
        faceLandmark68Net: faceapi.nets.faceLandmark68Net.isLoaded,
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

export type FaceDetectionStatus = 'OK' | 'NO_FACE' | 'MULTIPLE_FACES' | 'LOW_QUALITY';

export interface FaceDetectionResult {
  status: FaceDetectionStatus;
  descriptor: number[];
  detection?: faceapi.FaceDetection;
  landmarks?: faceapi.FaceLandmarks68;
  isCentered: boolean;
  faceCount: number;
  score: number;
  qualityMessage: string;
}

/**
 * Checks whether a 128-D face descriptor is finite and non-zero.
 */
export function isValidFaceDescriptor(descriptor: number[] | Float32Array | null | undefined): boolean {
  if (!descriptor || descriptor.length !== 128) return false;
  let sqSum = 0;
  for (let i = 0; i < 128; i++) {
    const v = descriptor[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    sqSum += v * v;
  }
  return Math.sqrt(sqSum) > 0.1;
}

/**
 * Detects faces in a video element using identical detector, landmark, and embedding
 * pipeline for both enrollment and attendance scanning.
 * Rejects empty frames, low-confidence boxes, zero vectors, and multiple faces.
 */
export async function detectFaceInVideo(
  videoElement: HTMLVideoElement
): Promise<FaceDetectionResult> {
  if (
    !modelsLoaded ||
    videoElement.readyState < 2 ||
    videoElement.videoWidth === 0 ||
    videoElement.videoHeight === 0
  ) {
    return {
      status: 'NO_FACE',
      descriptor: [],
      isCentered: false,
      faceCount: 0,
      score: 0,
      qualityMessage: 'Initializing camera feed...',
    };
  }

  const options = new faceapi.SsdMobilenetv1Options({
    minConfidence: 0.54,
    maxResults: 5,
  });

  const results = await faceapi
    .detectAllFaces(videoElement, options)
    .withFaceLandmarks(false)
    .withFaceDescriptors();

  const videoWidth = videoElement.videoWidth || 640;
  const videoHeight = videoElement.videoHeight || 480;

  // Keep plausible foreground faces (at least 11% frame height)
  const significantFaces = results.filter(
    (r) => r.detection.score >= 0.54 && r.detection.box.height / videoHeight >= 0.11
  );

  if (significantFaces.length === 0) {
    return {
      status: 'NO_FACE',
      descriptor: [],
      isCentered: false,
      faceCount: 0,
      score: 0,
      qualityMessage: 'No face detected. Please face the camera.',
    };
  }

  if (significantFaces.length > 1) {
    return {
      status: 'MULTIPLE_FACES',
      descriptor: [],
      isCentered: false,
      faceCount: significantFaces.length,
      score: 0,
      qualityMessage: `${significantFaces.length} faces detected. Only one person at a time.`,
    };
  }

  const primary = significantFaces[0];
  const descriptorArr = Array.from(primary.descriptor);

  if (!isValidFaceDescriptor(descriptorArr)) {
    return {
      status: 'LOW_QUALITY',
      descriptor: [],
      isCentered: false,
      faceCount: 1,
      score: primary.detection.score,
      qualityMessage: 'Face crop unclear. Hold still in good lighting.',
    };
  }

  const box = primary.detection.box;
  const heightRatio = box.height / videoHeight;
  const boxCenterX = box.x + box.width / 2;
  const boxCenterY = box.y + box.height / 2;
  const xOffset = Math.abs(boxCenterX - videoWidth / 2) / videoWidth;
  const yOffset = Math.abs(boxCenterY - videoHeight / 2) / videoHeight;

  // Landmark head-tilt & orientation sanity check
  const leftEye = primary.landmarks.getLeftEye();
  const rightEye = primary.landmarks.getRightEye();
  let excessiveTilt = false;
  if (leftEye.length > 0 && rightEye.length > 0) {
    const leftEyeCenter = {
      x: leftEye.reduce((s, p) => s + p.x, 0) / leftEye.length,
      y: leftEye.reduce((s, p) => s + p.y, 0) / leftEye.length,
    };
    const rightEyeCenter = {
      x: rightEye.reduce((s, p) => s + p.x, 0) / rightEye.length,
      y: rightEye.reduce((s, p) => p.y, 0) / rightEye.length,
    };
    const dx = Math.abs(rightEyeCenter.x - leftEyeCenter.x);
    const dy = Math.abs(rightEyeCenter.y - leftEyeCenter.y);
    if (dx < 8 || dy / dx > 0.36) {
      excessiveTilt = true;
    }
  }

  let isCentered = true;
  let qualityMessage = 'Face detected & aligned';

  if (heightRatio < 0.16) {
    isCentered = false;
    qualityMessage = 'Please move closer to the camera';
  } else if (heightRatio > 0.85) {
    isCentered = false;
    qualityMessage = 'Please step slightly back from camera';
  } else if (xOffset > 0.34 || yOffset > 0.34) {
    isCentered = false;
    qualityMessage = 'Center your face inside the oval guide';
  } else if (excessiveTilt) {
    isCentered = false;
    qualityMessage = 'Look straight at the camera without tilting';
  }

  return {
    status: 'OK',
    descriptor: descriptorArr,
    detection: primary.detection,
    landmarks: primary.landmarks,
    isCentered,
    faceCount: 1,
    score: primary.detection.score,
    qualityMessage,
  };
}

/**
 * Averages multiple 128-D descriptors captured during enrollment into a stable centroid,
 * filtering out outlier frames that deviate far from the initial cluster.
 * Keeps native FaceRecognitionNet Euclidean scale intact (no unit re-normalization).
 */
export function averageFaceDescriptors(samples: number[][]): number[] {
  const valid = samples.filter((s) => isValidFaceDescriptor(s));
  if (valid.length === 0) {
    throw new Error('No valid face samples captured.');
  }
  if (valid.length === 1) return valid[0];

  // Filter extreme outliers relative to the medoid sample (immune to single-frame spikes)
  let filtered = valid;
  if (valid.length >= 3) {
    let bestMedoidIdx = 0;
    let lowestTotalDist = Infinity;
    for (let i = 0; i < valid.length; i++) {
      let total = 0;
      for (let j = 0; j < valid.length; j++) {
        if (i !== j) total += calculateEuclideanDistance(valid[i], valid[j]);
      }
      if (total < lowestTotalDist) {
        lowestTotalDist = total;
        bestMedoidIdx = i;
      }
    }
    const medoid = valid[bestMedoidIdx];
    const kept = valid.filter((vec) => calculateEuclideanDistance(vec, medoid) < 0.40);
    if (kept.length >= 2) {
      filtered = kept;
    }
  }

  const centroid = new Array<number>(128).fill(0);
  for (const vec of filtered) {
    for (let i = 0; i < 128; i++) {
      centroid[i] += vec[i];
    }
  }
  for (let i = 0; i < 128; i++) {
    centroid[i] = Number((centroid[i] / filtered.length).toFixed(6));
  }
  return centroid;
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
 * Calibrated threshold for FaceRecognitionNet with SsdMobilenetv1 + FaceLandmark68Net:
 * - Same person live webcam distance: typically 0.25 to 0.46
 * - Different person distance: typically 0.78 to 1.35+
 * - Recommended balanced threshold: 0.56
 */
export const DEFAULT_MATCH_THRESHOLD = 0.56;

/**
 * Converts Euclidean distance to an intuitive 0-100% similarity score.
 * Exact match (0.00) -> 100%, threshold boundary -> 62%, stranger (1.0+) -> 0%.
 */
export function computeSimilarityPercent(distance: number, threshold: number = DEFAULT_MATCH_THRESHOLD): number {
  if (distance <= 0) return 100;
  if (distance <= threshold) {
    return Math.max(62, Math.min(100, Math.round(100 - (distance / threshold) * 38)));
  }
  return Math.max(0, Math.round(62 * (1 - Math.min(1, (distance - threshold) / (1.0 - threshold)))));
}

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
    .filter((s) => isValidFaceDescriptor(s.faceDescriptor))
    .map((s) => {
      const distance = calculateEuclideanDistance(queryDescriptor, s.faceDescriptor);
      const confidence = computeSimilarityPercent(distance, threshold);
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

  // Ambiguity guard: reject if two distinct employees are both within threshold and separated by < 0.05
  if (secondBest && secondBest.distance <= threshold && secondBest.distance - best.distance < 0.05) {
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
