/**
 * Grid-search channel multipliers against labeled cases.
 * evaluateCase(caseData, multipliers) must return { selection: { precision, recall, f1, meanIou? } }.
 * Returns ranked candidates (best mean F1, then IoU, then recall); never mutates production weights.
 */
export function gridSearchWeights(cases = [], multiplierGrid = [1], evaluateCase) {
  if (typeof evaluateCase !== 'function') throw new Error('gridSearchWeights requires an evaluateCase function');
  const multipliers = (multiplierGrid || [1]).filter(m => Number.isFinite(Number(m)) && Number(m) >= 0);
  if (multipliers.length === 0) throw new Error('multiplier grid must contain at least one non-negative number');
  const channels = ['audio', 'visual', 'speech', 'heatmap'];
  const combos = [];
  const walk = (idx, current) => {
    if (idx === channels.length) { combos.push({ ...current }); return; }
    for (const m of multipliers) { current[channels[idx]] = m; walk(idx + 1, current); }
  };
  walk(0, {});

  const results = combos.map(multipliersUsed => {
    let precisionSum = 0;
    let recallSum = 0;
    let f1Sum = 0;
    let iouSum = 0;
    let iouCount = 0;
    let measured = 0;
    for (const caseData of cases) {
      const outcome = evaluateCase(caseData, multipliersUsed);
      const selection = outcome?.selection;
      if (!selection || !Number.isFinite(Number(selection.f1))) continue;
      precisionSum += Number(selection.precision || 0);
      recallSum += Number(selection.recall || 0);
      f1Sum += Number(selection.f1 || 0);
      if (selection.meanIou != null && Number.isFinite(Number(selection.meanIou))) {
        iouSum += Number(selection.meanIou);
        iouCount++;
      }
      measured++;
    }
    return {
      multipliers: multipliersUsed,
      cases: measured,
      meanPrecision: measured ? Number((precisionSum / measured).toFixed(4)) : null,
      meanRecall: measured ? Number((recallSum / measured).toFixed(4)) : null,
      meanF1: measured ? Number((f1Sum / measured).toFixed(4)) : null,
      meanIou: iouCount ? Number((iouSum / iouCount).toFixed(4)) : null,
    };
  });
  results.sort((a, b) =>
    (b.meanF1 ?? -1) - (a.meanF1 ?? -1) ||
    (b.meanIou ?? -1) - (a.meanIou ?? -1) ||
    (b.meanRecall ?? -1) - (a.meanRecall ?? -1)
  );
  return results;
}
