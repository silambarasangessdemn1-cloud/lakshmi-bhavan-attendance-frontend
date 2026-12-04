import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';

const frontendRoot = path.resolve(import.meta.dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slb-fe-tests-'));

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
const frModPath = transpileTs('src/utils/faceRecognition.ts', [
  [
    /import \* as faceapi from .*\n/,
    'const faceapi = { nets: { ssdMobilenetv1: { isLoaded: false }, faceLandmark68Net: { isLoaded: false }, faceRecognitionNet: { isLoaded: false } }, SsdMobilenetv1Options: class {}, detectAllFaces() {} };\n',
  ],
  [/import\.meta\.env\.DEV/g, 'false'],
]);
const fbModPath = transpileTs('src/utils/faceAttendanceFeedback.ts', [
  ['./formatters', fmtModPath],
]);

const {
  isValidFaceDescriptor,
  evaluateFaceMatch,
  DEFAULT_MATCH_THRESHOLD,
  LEGACY_SINGLE_TEMPLATE_CAP,
} = await import(frModPath);
const {
  buildAttendanceResultPopup,
  buildNotMatchedPopup,
  buildAttendanceSaveFailedPopup,
} = await import(fbModPath);
const { formatTime12Hour } = await import(fmtModPath);

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeVector(seed, scale = 0.16) {
  return Array.from({ length: 128 }, (_, i) =>
    Number((Math.sin(seed + i * 0.23) * scale).toFixed(6))
  );
}

test('isValidFaceDescriptor validates 128 finite non-zero floats only', () => {
  assert.equal(isValidFaceDescriptor(makeVector(1)), true);
  assert.equal(isValidFaceDescriptor(makeVector(1).slice(0, 127)), false);
  assert.equal(isValidFaceDescriptor(new Array(128).fill(0)), false);
  const withNaN = makeVector(1);
  withNaN[10] = Number.NaN;
  assert.equal(isValidFaceDescriptor(withNaN), false);
});

test('evaluateFaceMatch matches valid 4-pose registered employee accurately', () => {
  const pose1 = makeVector(1.0);
  const pose2 = pose1.map((v, i) => v + (i % 2 === 0 ? 0.01 : -0.01));
  const pose3 = pose1.map((v, i) => v + (i % 3 === 0 ? 0.012 : -0.008));
  const pose4 = pose1.map((v) => v * 0.99);
  const roster = [
    {
      id: 'EMP-A',
      name: 'Tamil',
      branchId: 'br-a',
      faceDescriptors: [pose1, pose2, pose3, pose4],
    },
    {
      id: 'EMP-B',
      name: 'Surya',
      branchId: 'br-a',
      faceDescriptors: [makeVector(5.5)],
    },
  ];

  const result = evaluateFaceMatch(pose1, roster, DEFAULT_MATCH_THRESHOLD, 'EMP-A');
  assert.ok(result.candidate);
  assert.equal(result.candidate.staffId, 'EMP-A');
  assert.equal(result.rejectionReason, 'NONE');
  assert.equal(result.testedStaff.templatesValid, true);
  assert.equal(result.testedStaff.validTemplateCount, 4);
});

test('evaluateFaceMatch strictly rejects unregistered face without guessing', () => {
  const roster = [
    {
      id: 'EMP-A',
      name: 'Tamil',
      faceDescriptors: [makeVector(1.0), makeVector(1.01)],
    },
  ];
  const stranger = makeVector(8.2);
  const result = evaluateFaceMatch(stranger, roster, DEFAULT_MATCH_THRESHOLD);
  assert.equal(result.candidate, null);
  assert.equal(result.rejectionReason, 'DISTANCE_EXCEEDS_THRESHOLD');
  assert.ok(result.bestDistance > DEFAULT_MATCH_THRESHOLD);
});

test('evaluateFaceMatch rejects ambiguous closely competing candidates', () => {
  const base = makeVector(3.0);
  const almostSame = base.map((v, i) => v + (i === 0 ? 0.02 : 0));
  const roster = [
    { id: 'EMP-1', name: 'One', faceDescriptors: [base] },
    { id: 'EMP-2', name: 'Two', faceDescriptors: [almostSame] },
  ];
  const result = evaluateFaceMatch(base, roster, DEFAULT_MATCH_THRESHOLD);
  assert.equal(result.candidate, null);
  assert.equal(result.rejectionReason, 'AMBIGUOUS_MATCH');
});

test('evaluateFaceMatch enforces stricter ceiling for legacy single-template accounts', () => {
  const enrolled = makeVector(4.0);
  // Shift live scan so distance is ~0.48 (above 0.46 legacy cap, below 0.50 multi-template threshold)
  const deltaPerDim = 0.48 / Math.sqrt(128);
  const shifted = enrolled.map((v) => v + deltaPerDim);

  const singleRoster = [{ id: 'LEGACY-1', name: 'Old', faceDescriptors: [enrolled] }];
  const resSingle = evaluateFaceMatch(shifted, singleRoster, DEFAULT_MATCH_THRESHOLD);
  assert.equal(resSingle.candidate, null);
  assert.equal(resSingle.effectiveThreshold, LEGACY_SINGLE_TEMPLATE_CAP);
  assert.equal(resSingle.rejectionReason, 'DISTANCE_EXCEEDS_THRESHOLD');
});

test('buildAttendanceResultPopup renders server check-in and check-out times cleanly', () => {
  assert.equal(formatTime12Hour('09:05'), '09:05 AM');
  assert.equal(formatTime12Hour('18:15'), '06:15 PM');

  const checkInPopup = buildAttendanceResultPopup(
    {
      success: true,
      actionTaken: 'check-in',
      recordedTime: '09:05',
      staff: { id: 'test-001', name: 'Tamil', designation: 'Staff' },
    },
    { staffId: 'test-001', name: 'Tamil' }
  );
  assert.equal(checkInPopup.kind, 'match_success');
  assert.equal(checkInPopup.title, 'Face Matched Successfully!');
  assert.equal(checkInPopup.greeting, 'Welcome, Tamil.');
  assert.equal(checkInPopup.messageLines[0], 'Your check-in time is 09:05 AM.');

  const checkOutPopup = buildAttendanceResultPopup(
    {
      success: true,
      actionTaken: 'check-out',
      recordedTime: '18:15',
      staff: { id: 'test-001', name: 'Tamil', designation: 'Staff' },
    },
    { staffId: 'test-001', name: 'Tamil' }
  );
  assert.equal(checkOutPopup.kind, 'match_success');
  assert.equal(checkOutPopup.greeting, 'Thank you, Tamil.');
  assert.equal(checkOutPopup.messageLines[0], 'Your check-out time is 06:15 PM.');
});

test('popups reject missing server time, duplicate scans, save failure, and unmatched faces cleanly', () => {
  const missingTimePopup = buildAttendanceResultPopup(
    { success: true, actionTaken: 'check-in' },
    { staffId: 'test-001', name: 'Tamil' }
  );
  assert.equal(missingTimePopup.kind, 'save_failed');
  assert.equal(missingTimePopup.title, 'Face Matched, but Attendance Was Not Recorded');

  const dupPopup = buildAttendanceResultPopup(
    {
      success: false,
      duplicateBlocked: true,
      message: 'Check-in for Tamil was recorded just now at 09:05.',
    },
    { staffId: 'test-001', name: 'Tamil' }
  );
  assert.equal(dupPopup.kind, 'duplicate_blocked');
  assert.equal(dupPopup.title, 'Duplicate Scan Blocked');

  const saveFailPopup = buildAttendanceSaveFailedPopup(
    { staffId: 'test-001', name: 'Tamil' },
    'HTTP Error 500'
  );
  assert.equal(saveFailPopup.kind, 'save_failed');
  assert.equal(saveFailPopup.title, 'Face Matched, but Attendance Was Not Recorded');

  const notMatched = buildNotMatchedPopup();
  assert.equal(notMatched.kind, 'not_matched');
  assert.equal(notMatched.title, 'Face Not Matched');
  assert.equal(notMatched.staffName, undefined);
  assert.equal(notMatched.staffId, undefined);
  assert.ok(notMatched.messageLines.includes('Attendance was not recorded.'));
});

test('FaceAttendanceModal source stops all camera media tracks and closes only after backend success', () => {
  const modalSrc = fs.readFileSync(
    path.join(frontendRoot, 'src/components/FaceAttendanceModal.tsx'),
    'utf8'
  );
  assert.match(modalSrc, /streamRef\.current\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(modalSrc, /videoRef\.current\.srcObject = null/);
  assert.match(
    modalSrc,
    /if \(popup\.kind === 'match_success'\)[\s\S]*stopCamera\(\);[\s\S]*onAttendanceRecordedSuccessRef\.current\(popup\)/
  );
});

test('FaceRegistrationModal enforces video readiness, full track cleanup, and non-blocking capture button', () => {
  const regSrc = fs.readFileSync(
    path.join(frontendRoot, 'src/components/FaceRegistrationModal.tsx'),
    'utf8'
  );
  assert.match(regSrc, /waitForVideoReady/);
  assert.match(regSrc, /streamRef\.current\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(regSrc, /videoRef\.current\.srcObject = null/);
  assert.doesNotMatch(regSrc, /!detectionState\.isCentered\s*\|\|[\s\S]{0,120}Capture/);
});
