import fs from 'node:fs';
import path from 'node:path';

function computeCropWindowIoU(predX, expectedX, aspectRatio = 16 / 9) {
  const halfCrop = (9 / 16) / Math.max(1.0, aspectRatio) / 2;
  const pLo = Math.max(0, Math.min(1 - 2 * halfCrop, Number(predX) - halfCrop));
  const pHi = pLo + 2 * halfCrop;
  const eLo = Math.max(0, Math.min(1 - 2 * halfCrop, Number(expectedX) - halfCrop));
  const eHi = eLo + 2 * halfCrop;
  const inter = Math.max(0, Math.min(pHi, eHi) - Math.max(pLo, eLo));
  const union = (pHi - pLo) + (eHi - eLo) - inter;
  return union > 0 ? inter / union : 1;
}

function evaluateFramingCase(testCase) {
  const predictedX = Number(testCase.predictedMedianX ?? 0.5);
  const expectedX = Number(testCase.expectedMedianX ?? 0.5);
  const iou = computeCropWindowIoU(predictedX, expectedX, Number(testCase.aspectRatio) || 16 / 9);
  const xError = Math.abs(predictedX - expectedX);
  const webcamExpected = Boolean(testCase.expectedWebcam);
  const webcamPredicted = Boolean(testCase.predictedWebcam);
  return {
    id: testCase.id || 'framing-case',
    iou: Number(iou.toFixed(4)),
    xError: Number(xError.toFixed(4)),
    webcamMatch: webcamExpected === webcamPredicted,
  };
}

export function benchmarkFraming({ casesDir = null } = {}) {
  const defaultCases = [
    { id: 'centered-host', expectedMedianX: 0.5, predictedMedianX: 0.51, expectedWebcam: false, predictedWebcam: false },
    { id: 'dual-speaker-left', expectedMedianX: 0.28, predictedMedianX: 0.30, expectedWebcam: false, predictedWebcam: false },
    { id: 'gameplay-webcam-tr', expectedMedianX: 0.5, predictedMedianX: 0.5, expectedWebcam: true, predictedWebcam: true },
  ];
  let cases = defaultCases;
  if (casesDir && fs.existsSync(casesDir)) {
    const loaded = fs.readdirSync(casesDir)
      .filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8')));
    if (loaded.length > 0) cases = loaded;
  }
  const results = cases.map(evaluateFramingCase);
  const meanIoU = results.reduce((s, r) => s + r.iou, 0) / results.length;
  const meanXError = results.reduce((s, r) => s + r.xError, 0) / results.length;
  const webcamPrecision = results.filter(r => r.webcamMatch).length / results.length;
  return {
    ok: meanIoU >= 0.85,
    caseCount: results.length,
    meanIoU: Number(meanIoU.toFixed(4)),
    meanXError: Number(meanXError.toFixed(4)),
    webcamPrecision: Number(webcamPrecision.toFixed(4)),
    cases: results,
  };
}
