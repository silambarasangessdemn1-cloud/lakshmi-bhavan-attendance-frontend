import * as faceapi from '@vladmandic/face-api';

let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;
let modelLoadError: string | null = null;
let failedModelUrl: string | null = null;

function getModelsBaseUrl(): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
  return `${base.replace(/\/$/, '')}/models`;
}

export interface ModelLoadState {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  ssdMobilenetv1: boolean;
  faceLandmark68Net: boolean;
  faceRecognitionNet: boolean;
  modelUrl: string;
  failedModelUrl: string | null;
  error: string | null;
}

export function getModelLoadState(): ModelLoadState {
  const status: ModelLoadState['status'] = modelsLoaded
    ? 'loaded'
    : modelLoadError
    ? 'error'
    : modelsLoadingPromise
    ? 'loading'
    : 'idle';
  return {
    status,
    ssdMobilenetv1: faceapi.nets.ssdMobilenetv1.isLoaded,
    faceLandmark68Net: faceapi.nets.faceLandmark68Net.isLoaded,
    faceRecognitionNet: faceapi.nets.faceRecognitionNet.isLoaded,
    modelUrl: getModelsBaseUrl(),
    failedModelUrl,
    error: modelLoadError,
  };
}

/**
 * Loads face recognition neural models once from the local /models directory:
 * - SsdMobilenetv1: accurate face bounding-box localization under varied lighting
 * - FaceLandmark68Net: full 68-point facial landmark alignment before descriptor extraction
 * - FaceRecognitionNet: ResNet-34 128-dimensional biometric embedding extractor
 */
export async function loadFaceRecognitionModels(): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadingPromise) return modelsLoadingPromise;

  modelLoadError = null;
  failedModelUrl = null;
  modelsLoadingPromise = (async () => {
    const MODEL_URL = getModelsBaseUrl();
    const steps: Array<{ name: string; manifest: string; load: () => Promise<void> }> = [
      {
        name: 'ssdMobilenetv1',
        manifest: `${MODEL_URL}/ssd_mobilenetv1_model-weights_manifest.json`,
        load: () => faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
      },
      {
        name: 'faceLandmark68Net',
        manifest: `${MODEL_URL}/face_landmark_68_model-weights_manifest.json`,
        load: () => faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      },
      {
        name: 'faceRecognitionNet',
        manifest: `${MODEL_URL}/face_recognition_model-weights_manifest.json`,
        load: () => faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      },
    ];

    try {
      await Promise.all(
        steps.map(async (step) => {
          try {
            await step.load();
          } catch (err) {
            if (!failedModelUrl) failedModelUrl = step.manifest;
            throw err;
          }
        })
      );

      modelsLoaded = true;
      modelLoadError = null;
      failedModelUrl = null;
    } catch (err: any) {
      modelsLoadingPromise = null;
      modelLoadError = err?.message || 'Failed to load face recognition models.';
      console.error('[FaceAPI] Model load error:', { failedModelUrl, message: modelLoadError });
      throw new Error(
        failedModelUrl
          ? `Failed to load face recognition model from ${failedModelUrl}`
          : 'Failed to load local face recognition models.'
      );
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
  heightRatio: number;
  qualityMessage: string;
}

/**
 * Validates that a face descriptor is a finite, non-zero 128-dimensional vector.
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

export interface DetectFaceOptions {
  minConfidence?: number;
  minHeightRatio?: number;
}

/**
 * Detects faces in a live video frame using an identical neural pipeline for enrollment and scanning.
 */
export async function detectFaceInVideo(
  videoElement: HTMLVideoElement,
  detectOpts?: DetectFaceOptions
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
      heightRatio: 0,
      qualityMessage: 'Starting camera…',
    };
  }

  const minConfidence = detectOpts?.minConfidence ?? 0.48;
  const minHeightRatio = detectOpts?.minHeightRatio ?? 0.11;

  const options = new faceapi.SsdMobilenetv1Options({
    minConfidence,
    maxResults: 5,
  });

  const results = await faceapi
    .detectAllFaces(videoElement, options)
    .withFaceLandmarks(false)
    .withFaceDescriptors();

  const videoWidth = videoElement.videoWidth || 640;
  const videoHeight = videoElement.videoHeight || 480;

  // Filter plausible foreground faces
  const significantFaces = results.filter(
    (r) => r.detection.score >= minConfidence && r.detection.box.height / videoHeight >= minHeightRatio
  );

  if (significantFaces.length === 0) {
    return {
      status: 'NO_FACE',
      descriptor: [],
      isCentered: false,
      faceCount: 0,
      score: 0,
      heightRatio: 0,
      qualityMessage: 'No face detected — move closer and face the camera',
    };
  }

  if (significantFaces.length > 1) {
    return {
      status: 'MULTIPLE_FACES',
      descriptor: [],
      isCentered: false,
      faceCount: significantFaces.length,
      score: 0,
      heightRatio: 0,
      qualityMessage: 'Multiple faces detected — ensure only one person is visible',
    };
  }

  const primary = significantFaces[0];
  const descriptorArr = Array.from(primary.descriptor);
  const box = primary.detection.box;
  const heightRatio = box.height / videoHeight;

  if (!isValidFaceDescriptor(descriptorArr)) {
    return {
      status: 'LOW_QUALITY',
      descriptor: [],
      isCentered: false,
      faceCount: 1,
      score: primary.detection.score,
      heightRatio,
      qualityMessage: 'Face crop unclear. Hold still in even lighting.',
    };
  }

  const boxCenterX = box.x + box.width / 2;
  const boxCenterY = box.y + box.height / 2;
  const xOffset = Math.abs(boxCenterX - videoWidth / 2) / videoWidth;
  const yOffset = Math.abs(boxCenterY - videoHeight / 2) / videoHeight;

  // Landmark head roll & pose sanity checks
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
    if (dx < 8 || dy / dx > 0.38) {
      excessiveTilt = true;
    }
  }

  let isCentered = true;
  let qualityMessage = 'Face detected & ready';

  if (heightRatio < 0.13) {
    isCentered = false;
    qualityMessage = 'Move slightly closer to camera';
  } else if (heightRatio > 0.88) {
    isCentered = false;
    qualityMessage = 'Step slightly back from camera';
  } else if (xOffset > 0.36 || yOffset > 0.36) {
    isCentered = false;
    qualityMessage = 'Center your face inside the oval guide';
  } else if (excessiveTilt) {
    isCentered = false;
    qualityMessage = 'Hold head upright without tilting';
  }

  return {
    status: 'OK',
    descriptor: descriptorArr,
    detection: primary.detection,
    landmarks: primary.landmarks,
    isCentered,
    faceCount: 1,
    score: primary.detection.score,
    heightRatio,
    qualityMessage,
  };
}

/**
 * Calculates Euclidean distance between two 128-dimensional biometric vectors.
 */
export function calculateEuclideanDistance(desc1: number[], desc2: number[]): number {
  if (!desc1 || !desc2 || desc1.length !== 128 || desc2.length !== 128) return 999;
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
  secondSampleDistance?: number;
  top2MeanDistance: number;
  templateCount: number;
  confidencePercent: number;
}

export type MatchRejectionReason =
  | 'NO_ENROLLED_TEMPLATES'
  | 'INVALID_LIVE_DESCRIPTOR'
  | 'DISTANCE_EXCEEDS_THRESHOLD'
  | 'MULTI_SAMPLE_MISMATCH'
  | 'AMBIGUOUS_MATCH'
  | 'NONE';

export interface TestedStaffDiagnostic {
  staffId: string;
  staffName: string;
  branchId?: string;
  rawTemplateCount: number;
  validTemplateCount: number;
  descriptorLengths: number[];
  templatesValid: boolean;
  distance?: number;
  secondSampleDistance?: number;
  effectiveThreshold: number;
}

export interface MatchEvaluationResult {
  candidate: MatchCandidate | null;
  bestStaffId?: string;
  bestStaffName?: string;
  bestDistance?: number;
  bestTemplateCount?: number;
  effectiveThreshold?: number;
  secondSampleDistance?: number;
  secondBestStaffId?: string;
  secondBestDistance?: number;
  marginToSecondBest?: number;
  rejectionReason: MatchRejectionReason;
  testedStaff?: TestedStaffDiagnostic;
}

/**
 * Calibrated threshold for FaceRecognitionNet with SsdMobilenetv1 + FaceLandmark68Net:
 * - Real enrolled employee live webcam distance: ~0.24 to 0.48 across poses/lighting
 * - Unrelated staff/strangers measured in production DB: >= 0.625 (similar strangers ~0.52-0.62)
 * - Recommended strict balanced threshold: 0.50 (strict enough to reject strangers, reliable for real scans)
 */
export const DEFAULT_MATCH_THRESHOLD = 0.50;
export const LEGACY_SINGLE_TEMPLATE_CAP = 0.46;
export const AMBIGUITY_MARGIN_MIN = 0.06;

/**
 * Converts Euclidean distance into a human-readable similarity percentage (0-100%).
 */
export function computeSimilarityPercent(
  distance: number,
  threshold: number = DEFAULT_MATCH_THRESHOLD
): number {
  if (!Number.isFinite(distance) || distance >= 1.2) return 0;
  if (distance <= 0) return 100;
  if (distance <= threshold) {
    return Math.max(70, Math.min(100, Math.round(100 - (distance / threshold) * 30)));
  }
  return Math.max(0, Math.round(69 * (1 - Math.min(1, (distance - threshold) / (1.0 - threshold)))));
}

/**
 * Evaluates a live 128-D face descriptor strictly against all enrolled staff templates.
 * Each enrolled employee can store multiple un-averaged pose templates (`faceDescriptors`).
 */
export function evaluateFaceMatch(
  queryDescriptor: number[],
  enrolledStaff: Array<{
    id: string;
    name: string;
    branchId?: string;
    faceDescriptor?: number[];
    faceDescriptors?: number[][];
  }>,
  threshold: number = DEFAULT_MATCH_THRESHOLD,
  testedStaffId?: string
): MatchEvaluationResult {
  if (!isValidFaceDescriptor(queryDescriptor)) {
    return {
      candidate: null,
      rejectionReason: 'INVALID_LIVE_DESCRIPTOR',
    };
  }

  if (!enrolledStaff || enrolledStaff.length === 0) {
    return {
      candidate: null,
      rejectionReason: 'NO_ENROLLED_TEMPLATES',
    };
  }

  const getStaffTemplates = (s: {
    faceDescriptor?: number[];
    faceDescriptors?: number[][];
  }) => {
    const rawTemplates =
      Array.isArray(s.faceDescriptors) && s.faceDescriptors.length > 0
        ? s.faceDescriptors
        : s.faceDescriptor
        ? [s.faceDescriptor]
        : [];
    const descriptorLengths = rawTemplates.map((t) => (Array.isArray(t) ? t.length : 0));
    const validTemplates = rawTemplates.filter(isValidFaceDescriptor);
    return { rawTemplates, descriptorLengths, validTemplates };
  };

  let testedStaffDiagnostic: TestedStaffDiagnostic | undefined;
  if (testedStaffId && testedStaffId !== 'AUTO') {
    const target = enrolledStaff.find((s) => s.id === testedStaffId);
    if (target) {
      const { rawTemplates, descriptorLengths, validTemplates } = getStaffTemplates(target);
      const sampleDistances = validTemplates
        .map((tmpl) => calculateEuclideanDistance(queryDescriptor, tmpl))
        .sort((a, b) => a - b);
      const eff =
        validTemplates.length === 1 ? Math.min(threshold, LEGACY_SINGLE_TEMPLATE_CAP) : threshold;
      testedStaffDiagnostic = {
        staffId: target.id,
        staffName: target.name,
        branchId: target.branchId,
        rawTemplateCount: rawTemplates.length,
        validTemplateCount: validTemplates.length,
        descriptorLengths,
        templatesValid: rawTemplates.length > 0 && validTemplates.length === rawTemplates.length,
        distance: sampleDistances[0],
        secondSampleDistance: sampleDistances[1],
        effectiveThreshold: eff,
      };
    }
  }

  const ranked = enrolledStaff
    .map((s) => {
      const { rawTemplates, descriptorLengths, validTemplates } = getStaffTemplates(s);
      if (validTemplates.length === 0) return null;

      const sampleDistances = validTemplates
        .map((tmpl) => calculateEuclideanDistance(queryDescriptor, tmpl))
        .sort((a, b) => a - b);

      const bestDistance = sampleDistances[0];
      const secondSampleDistance = sampleDistances.length > 1 ? sampleDistances[1] : undefined;
      const top2MeanDistance =
        secondSampleDistance !== undefined ? (bestDistance + secondSampleDistance) / 2 : bestDistance;

      return {
        staffId: s.id,
        name: s.name,
        branchId: s.branchId,
        rawTemplateCount: rawTemplates.length,
        descriptorLengths,
        templatesValid: validTemplates.length === rawTemplates.length,
        distance: bestDistance,
        secondSampleDistance,
        top2MeanDistance,
        templateCount: validTemplates.length,
        confidencePercent: computeSimilarityPercent(bestDistance, threshold),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.distance - b.distance);

  if (ranked.length === 0) {
    return {
      candidate: null,
      rejectionReason: 'NO_ENROLLED_TEMPLATES',
      testedStaff: testedStaffDiagnostic,
    };
  }

  const best = ranked[0];
  const secondBest = ranked.length > 1 ? ranked[1] : undefined;
  const marginToSecondBest = secondBest ? secondBest.distance - best.distance : undefined;

  // Apply stricter ceiling for legacy single-template accounts lacking multi-angle coverage
  const effectiveThreshold =
    best.templateCount === 1 ? Math.min(threshold, LEGACY_SINGLE_TEMPLATE_CAP) : threshold;

  if (!testedStaffDiagnostic) {
    testedStaffDiagnostic = {
      staffId: best.staffId,
      staffName: best.name,
      branchId: best.branchId,
      rawTemplateCount: best.rawTemplateCount,
      validTemplateCount: best.templateCount,
      descriptorLengths: best.descriptorLengths,
      templatesValid: best.templatesValid,
      distance: best.distance,
      secondSampleDistance: best.secondSampleDistance,
      effectiveThreshold,
    };
  }

  // Gate 1: Strict primary distance check
  if (best.distance > effectiveThreshold) {
    return {
      candidate: null,
      bestStaffId: best.staffId,
      bestStaffName: best.name,
      bestDistance: best.distance,
      bestTemplateCount: best.templateCount,
      effectiveThreshold,
      secondSampleDistance: best.secondSampleDistance,
      secondBestStaffId: secondBest?.staffId,
      secondBestDistance: secondBest?.distance,
      marginToSecondBest,
      rejectionReason: 'DISTANCE_EXCEEDS_THRESHOLD',
      testedStaff: testedStaffDiagnostic,
    };
  }

  // Gate 2: Multi-sample corroboration (when multiple pose templates exist, at least 2 templates must support the match)
  if (
    best.templateCount >= 2 &&
    best.secondSampleDistance !== undefined &&
    (best.secondSampleDistance > effectiveThreshold + 0.15 ||
      best.top2MeanDistance > effectiveThreshold + 0.08)
  ) {
    return {
      candidate: null,
      bestStaffId: best.staffId,
      bestStaffName: best.name,
      bestDistance: best.distance,
      bestTemplateCount: best.templateCount,
      effectiveThreshold,
      secondSampleDistance: best.secondSampleDistance,
      secondBestStaffId: secondBest?.staffId,
      secondBestDistance: secondBest?.distance,
      marginToSecondBest,
      rejectionReason: 'MULTI_SAMPLE_MISMATCH',
      testedStaff: testedStaffDiagnostic,
    };
  }

  // Gate 3: Inter-employee separation margin (reject ambiguous matches when 2nd employee is also close)
  if (
    secondBest &&
    secondBest.distance <= effectiveThreshold + 0.06 &&
    marginToSecondBest !== undefined &&
    marginToSecondBest < AMBIGUITY_MARGIN_MIN
  ) {
    return {
      candidate: null,
      bestStaffId: best.staffId,
      bestStaffName: best.name,
      bestDistance: best.distance,
      bestTemplateCount: best.templateCount,
      effectiveThreshold,
      secondSampleDistance: best.secondSampleDistance,
      secondBestStaffId: secondBest.staffId,
      secondBestDistance: secondBest.distance,
      marginToSecondBest,
      rejectionReason: 'AMBIGUOUS_MATCH',
      testedStaff: testedStaffDiagnostic,
    };
  }

  return {
    candidate: best,
    bestStaffId: best.staffId,
    bestStaffName: best.name,
    bestDistance: best.distance,
    bestTemplateCount: best.templateCount,
    effectiveThreshold,
    secondSampleDistance: best.secondSampleDistance,
    secondBestStaffId: secondBest?.staffId,
    secondBestDistance: secondBest?.distance,
    marginToSecondBest,
    rejectionReason: 'NONE',
    testedStaff: testedStaffDiagnostic,
  };
}

export function findBestFaceMatch(
  queryDescriptor: number[],
  enrolledStaff: Array<{
    id: string;
    name: string;
    faceDescriptor?: number[];
    faceDescriptors?: number[][];
  }>,
  threshold: number = DEFAULT_MATCH_THRESHOLD
): MatchCandidate | null {
  return evaluateFaceMatch(queryDescriptor, enrolledStaff, threshold).candidate;
}
