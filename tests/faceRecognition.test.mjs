import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';

const frontendRoot = path.resolve(import.meta.dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slb-mp-tests-'));

function transpileTs(relPath, replacements = []) {
  let src = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
  for (const [pattern, replacement] of replacements) {
    src = src.replace(pattern, replacement);
  }
  const compiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const outFile = path.join(tmpDir, path.basename(relPath, '.ts') + '.mjs');
  fs.writeFileSync(outFile, compiled, 'utf8');
  return outFile;
}

const fmtModPath = transpileTs('src/utils/formatters.ts');
const mpModPath = transpileTs('src/utils/mediapipeFace.ts', [
  [
    /import \{ FaceLandmarker, FilesetResolver.*?\n/,
    'const FaceLandmarker = {}; const FilesetResolver = {};\n',
  ],
]);
const fbModPath = transpileTs('src/utils/faceAttendanceFeedback.ts', [
  ['./formatters', fmtModPath],
]);

const { evaluateMediaPipeLandmarks } = await import(mpModPath);
const {
  buildAttendanceResultPopup,
  buildNotMatchedPopup,
  buildAttendanceSaveFailedPopup,
} = await import(fbModPath);
const { formatTime12Hour } = await import(fmtModPath);

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeSyntheticFaceLandmarks({
  minX = 0.35,
  maxX = 0.65,
  minY = 0.25,
  maxY = 0.70,
  noseShift = 0.0,
} = {}) {
  const pts = Array.from({ length: 468 }, (_, idx) => {
    const t = idx / 468;
    return {
      x: minX + (maxX - minX) * ((idx % 10) / 9),
      y: minY + (maxY - minY) * t,
    };
  });
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  pts[33] = { x: minX + (maxX - minX) * 0.28, y: cy - 0.04 };
  pts[263] = { x: minX + (maxX - minX) * 0.72, y: cy - 0.04 };
  pts[1] = { x: cx + noseShift, y: cy };
  return pts;
}

test('evaluateMediaPipeLandmarks classifies no face, multiple faces, low light, far face, and ready states', () => {
  const noFace = evaluateMediaPipeLandmarks({ faceLandmarks: [], faceBlendshapes: [] }, 120);
  assert.equal(noFace.status, 'NO_FACE');
  assert.equal(noFace.faceCount, 0);

  const multiFace = evaluateMediaPipeLandmarks(
    { faceLandmarks: [makeSyntheticFaceLandmarks(), makeSyntheticFaceLandmarks()], faceBlendshapes: [] },
    120
  );
  assert.equal(multiFace.status, 'MULTIPLE_FACES');
  assert.equal(multiFace.faceCount, 2);

  const lowLight = evaluateMediaPipeLandmarks(
    { faceLandmarks: [makeSyntheticFaceLandmarks()], faceBlendshapes: [] },
    25
  );
  assert.equal(lowLight.status, 'INSUFFICIENT_LIGHTING');
  assert.equal(lowLight.message, 'Insufficient lighting');

  const farFace = evaluateMediaPipeLandmarks(
    { faceLandmarks: [makeSyntheticFaceLandmarks({ minX: 0.45, maxX: 0.52, minY: 0.45, maxY: 0.55 })], faceBlendshapes: [] },
    130
  );
  assert.equal(farFace.status, 'TOO_FAR');
  assert.equal(farFace.message, 'Move closer to the camera');

  const ready = evaluateMediaPipeLandmarks(
    {
      faceLandmarks: [makeSyntheticFaceLandmarks()],
      faceBlendshapes: [
        { categories: [{ categoryName: 'eyeBlinkLeft', score: 0.65, index: 9, displayName: '' }] },
      ],
    },
    135
  );
  assert.equal(ready.status, 'READY');
  assert.equal(ready.isProperlyPositioned, true);
  assert.ok(ready.blinkScore >= 0.6);
});

test('no face-api.js references remain in src/', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  const files = walk(path.join(frontendRoot, 'src'));
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /@vladmandic\/face-api|face-api\.js|TinyFaceDetector|FaceLandmark68Net|FaceRecognitionNet/);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(frontendRoot, 'package.json'), 'utf8'));
  assert.equal(Boolean(pkg.dependencies['@vladmandic/face-api']), false);
  assert.ok(pkg.dependencies['@mediapipe/tasks-vision']);
});

test('attendance popups render server-verified check-in/out, unrecognized, duplicate, and service errors accurately', () => {
  assert.equal(formatTime12Hour('09:05'), '09:05 AM');
  assert.equal(formatTime12Hour('18:15'), '06:15 PM');

  const inPopup = buildAttendanceResultPopup({
    success: true,
    matched: true,
    actionTaken: 'check-in',
    recordedTime: '09:05',
    staff: { id: 'test-001', name: 'Tamil', designation: 'Staff' },
  });
  assert.equal(inPopup.kind, 'match_success');
  assert.equal(inPopup.greeting, 'Welcome, Tamil.');
  assert.equal(inPopup.messageLines[0], 'Your check-in time is 09:05 AM.');

  const unmatchedPopup = buildAttendanceResultPopup({
    success: false,
    matched: false,
    rejectionReason: 'SIMILARITY_BELOW_THRESHOLD',
  });
  assert.equal(unmatchedPopup.kind, 'not_matched');
  assert.equal(unmatchedPopup.staffName, undefined);

  const serviceDownPopup = buildAttendanceResultPopup({
    success: false,
    matched: false,
    rejectionReason: 'RECOGNITION_SERVICE_ERROR',
    message: 'Face recognition service is unavailable.',
  });
  assert.equal(serviceDownPopup.kind, 'save_failed');

  assert.equal(buildNotMatchedPopup().kind, 'not_matched');
  assert.equal(buildAttendanceSaveFailedPopup({}, 'Timeout').kind, 'save_failed');
});

test('modals enforce MediaPipe lifecycle cleanup and server-only verification', () => {
  const regSrc = fs.readFileSync(path.join(frontendRoot, 'src/components/FaceRegistrationModal.tsx'), 'utf8');
  const attSrc = fs.readFileSync(path.join(frontendRoot, 'src/components/FaceAttendanceModal.tsx'), 'utf8');
  assert.match(regSrc, /streamRef\.current\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(regSrc, /videoRef\.current\.srcObject = null/);
  assert.match(attSrc, /streamRef\.current\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(attSrc, /if \(popup\.kind === 'match_success'\)[\s\S]*stopCamera\(\);/);
});
