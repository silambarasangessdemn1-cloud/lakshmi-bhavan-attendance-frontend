import { FaceLandmarker, FilesetResolver, FaceLandmarkerResult } from '@mediapipe/tasks-vision';

let faceLandmarker: FaceLandmarker | null = null;
let loadingPromise: Promise<void> | null = null;
let loadError: string | null = null;
let lastVideoTimestamp = -1;

function getBasePrefix(): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
  return base.replace(/\/$/, '');
}

export interface MediaPipeModelState {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  wasmPath: string;
  modelAssetPath: string;
  error: string | null;
}

export function getMediaPipeModelState(): MediaPipeModelState {
  const base = getBasePrefix();
  return {
    status: faceLandmarker
      ? 'loaded'
      : loadError
      ? 'error'
      : loadingPromise
      ? 'loading'
      : 'idle',
    wasmPath: `${base}/mediapipe/wasm`,
    modelAssetPath: `${base}/mediapipe/models/face_landmarker.task`,
    error: loadError,
  };
}

/**
 * Loads MediaPipe Tasks Vision FaceLandmarker once from local self-hosted WASM and .task bundle.
 */
export async function loadMediaPipeFaceLandmarker(): Promise<void> {
  if (faceLandmarker) return;
  if (loadingPromise) return loadingPromise;

  loadError = null;
  const base = getBasePrefix();
  const wasmPath = `${base}/mediapipe/wasm`;
  const modelAssetPath = `${base}/mediapipe/models/face_landmarker.task`;

  loadingPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(wasmPath);
      faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numFaces: 4,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
        minFaceDetectionConfidence: 0.55,
        minFacePresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      });
      loadError = null;
    } catch (err: any) {
      loadingPromise = null;
      const errMsg = err?.message || `Failed to load MediaPipe FaceLandmarker from ${modelAssetPath}`;
      loadError = errMsg;
      throw new Error(errMsg);
    }
  })();

  return loadingPromise;
}

export type MediaPipeFaceStatus =
  | 'CAMERA_NOT_READY'
  | 'NO_FACE'
  | 'MULTIPLE_FACES'
  | 'TOO_FAR'
  | 'INSUFFICIENT_LIGHTING'
  | 'POSITION_INSIDE_FRAME'
  | 'READY';

export interface BoundingBoxNorm {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface MediaPipeDetectionFrame {
  status: MediaPipeFaceStatus;
  faceCount: number;
  box?: BoundingBoxNorm;
  brightness: number;
  blinkScore: number;
  yawRatio: number;
  rollRatio: number;
  isProperlyPositioned: boolean;
  message: string;
  landmarks?: Array<{ x: number; y: number }>;
}

let lightCanvas: HTMLCanvasElement | null = null;
let captureCanvas: HTMLCanvasElement | null = null;

function estimateVideoBrightness(video: HTMLVideoElement): number {
  if (typeof document === 'undefined') return 128;
  if (!lightCanvas) {
    lightCanvas = document.createElement('canvas');
    lightCanvas.width = 48;
    lightCanvas.height = 36;
  }
  const ctx = lightCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 128;
  ctx.drawImage(video, 0, 0, 48, 36);
  const data = ctx.getImageData(0, 0, 48, 36).data;
  let sum = 0;
  const count = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return sum / Math.max(1, count);
}

/**
 * Evaluates bounding box geometry, blink blendshapes, yaw/roll posture, and ambient brightness
 * from MediaPipe FaceLandmarker output. Extracted pure logic enables direct unit testing.
 */
export function evaluateMediaPipeLandmarks(
  result: Pick<FaceLandmarkerResult, 'faceLandmarks' | 'faceBlendshapes'>,
  brightness: number
): MediaPipeDetectionFrame {
  const faces = result.faceLandmarks || [];
  const faceCount = faces.length;

  if (faceCount === 0) {
    return {
      status: 'NO_FACE',
      faceCount: 0,
      brightness: Math.round(brightness),
      blinkScore: 0,
      yawRatio: 0,
      rollRatio: 0,
      isProperlyPositioned: false,
      message: 'Position your face inside the frame',
    };
  }

  if (faceCount > 1) {
    return {
      status: 'MULTIPLE_FACES',
      faceCount,
      brightness: Math.round(brightness),
      blinkScore: 0,
      yawRatio: 0,
      rollRatio: 0,
      isProperlyPositioned: false,
      message: 'Multiple faces detected',
    };
  }

  const pts = faces[0];
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  const centerX = minX + width / 2;
  const centerY = minY + height / 2;

  const box: BoundingBoxNorm = {
    minX: Math.max(0, minX),
    minY: Math.max(0, minY),
    maxX: Math.min(1, maxX),
    maxY: Math.min(1, maxY),
    width,
    height,
    centerX,
    centerY,
  };

  // Approximate eye & nose geometry from standard MediaPipe 468/478 FaceMesh indices
  const leftEye = pts[33] || pts[0];
  const rightEye = pts[263] || pts[1];
  const noseTip = pts[1] || pts[4] || { x: centerX, y: centerY };

  const dx = Math.abs((rightEye?.x ?? 0.6) - (leftEye?.x ?? 0.4));
  const dy = Math.abs((rightEye?.y ?? 0.4) - (leftEye?.y ?? 0.4));
  const rollRatio = dx > 0.01 ? dy / dx : 0;

  const eyeMidX = ((leftEye?.x ?? centerX) + (rightEye?.x ?? centerX)) / 2;
  const yawRatio = dx > 0.01 ? (noseTip.x - eyeMidX) / dx : 0;

  // Blendshape blink score
  let blinkScore = 0;
  const blendCats = result.faceBlendshapes?.[0]?.categories || [];
  for (const cat of blendCats) {
    if (cat.categoryName === 'eyeBlinkLeft' || cat.categoryName === 'eyeBlinkRight') {
      if (cat.score > blinkScore) blinkScore = cat.score;
    }
  }

  const sampledLandmarks = pts.filter((_, idx) => idx % 4 === 0).map((p) => ({ x: p.x, y: p.y }));

  if (brightness < 42) {
    return {
      status: 'INSUFFICIENT_LIGHTING',
      faceCount: 1,
      box,
      brightness: Math.round(brightness),
      blinkScore,
      yawRatio,
      rollRatio,
      isProperlyPositioned: false,
      message: 'Insufficient lighting',
      landmarks: sampledLandmarks,
    };
  }

  if (height < 0.14 || width < 0.10) {
    return {
      status: 'TOO_FAR',
      faceCount: 1,
      box,
      brightness: Math.round(brightness),
      blinkScore,
      yawRatio,
      rollRatio,
      isProperlyPositioned: false,
      message: 'Move closer to the camera',
      landmarks: sampledLandmarks,
    };
  }

  const offCenterX = Math.abs(centerX - 0.5);
  const offCenterY = Math.abs(centerY - 0.5);
  if (offCenterX > 0.32 || offCenterY > 0.32 || height > 0.90 || rollRatio > 0.42) {
    return {
      status: 'POSITION_INSIDE_FRAME',
      faceCount: 1,
      box,
      brightness: Math.round(brightness),
      blinkScore,
      yawRatio,
      rollRatio,
      isProperlyPositioned: false,
      message: 'Position your face inside the frame',
      landmarks: sampledLandmarks,
    };
  }

  return {
    status: 'READY',
    faceCount: 1,
    box,
    brightness: Math.round(brightness),
    blinkScore,
    yawRatio,
    rollRatio,
    isProperlyPositioned: true,
    message: 'Face detected',
    landmarks: sampledLandmarks,
  };
}

/**
 * Runs one MediaPipe video frame inference with monotonically increasing timestamp.
 */
export function detectFaceFrameWithMediaPipe(video: HTMLVideoElement): MediaPipeDetectionFrame {
  if (
    !faceLandmarker ||
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0
  ) {
    return {
      status: 'CAMERA_NOT_READY',
      faceCount: 0,
      brightness: 0,
      blinkScore: 0,
      yawRatio: 0,
      rollRatio: 0,
      isProperlyPositioned: false,
      message: 'Initializing camera',
    };
  }

  let nowMs = performance.now();
  if (nowMs <= lastVideoTimestamp) {
    nowMs = lastVideoTimestamp + 1;
  }
  lastVideoTimestamp = nowMs;

  const result = faceLandmarker.detectForVideo(video, nowMs);
  const brightness = estimateVideoBrightness(video);
  return evaluateMediaPipeLandmarks(result, brightness);
}

/**
 * Draws the normalized MediaPipe bounding box and sparse facial landmarks onto a canvas overlay matching a mirrored video preview.
 */
export function drawMediaPipeOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  frame: MediaPipeDetectionFrame
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const targetW = video.clientWidth || video.videoWidth || 640;
  const targetH = video.clientHeight || video.videoHeight || 480;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!frame.box || frame.faceCount === 0) return;

  // Video has CSS transform -scale-x-100, so mirror X coordinates on overlay canvas to align visually
  const x = (1 - frame.box.maxX) * canvas.width;
  const y = frame.box.minY * canvas.height;
  const w = frame.box.width * canvas.width;
  const h = frame.box.height * canvas.height;

  const strokeColor =
    frame.status === 'MULTIPLE_FACES'
      ? '#f43f5e'
      : frame.isProperlyPositioned
      ? '#34d399'
      : '#fbbf24';

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 12);
  ctx.stroke();

  if (frame.landmarks && frame.landmarks.length > 0) {
    ctx.fillStyle = frame.isProperlyPositioned ? 'rgba(52, 211, 153, 0.7)' : 'rgba(251, 191, 36, 0.6)';
    for (const pt of frame.landmarks) {
      const lx = (1 - pt.x) * canvas.width;
      const ly = pt.y * canvas.height;
      ctx.fillRect(lx - 1, ly - 1, 2, 2);
    }
  }
}

/**
 * Captures and compresses a live video frame (un-mirrored original orientation) into JPEG base64
 * for InsightFace inference on the Python backend.
 */
export function captureCompressedFrame(
  video: HTMLVideoElement,
  maxWidth = 640,
  jpegQuality = 0.88
): string {
  if (!captureCanvas) {
    captureCanvas = document.createElement('canvas');
  }
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = vw > maxWidth ? maxWidth / vw : 1;
  captureCanvas.width = Math.round(vw * scale);
  captureCanvas.height = Math.round(vh * scale);

  const ctx = captureCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image capture context.');
  }
  ctx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);
  return captureCanvas.toDataURL('image/jpeg', jpegQuality);
}
