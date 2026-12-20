// js/scoring.js
// Deterministic 60-mark scoring engine for INFO8019 Pre-Sales Discovery Simulator

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
const round1 = (val) => Math.round(val * 10) / 10;

export function isQuestionUnlocked(question, unlockedFlags) {
  if (question.layer === 1 || !question.requiresFlags || question.requiresFlags.length === 0) {
    return true;
  }
  return question.requiresFlags.every((flag) => unlockedFlags.has(flag));
}

export function getUnlockedFlags(scenario, askedQuestionIds) {
  const byId = new Map(scenario.questions.map((q) => [q.id, q]));
  const flags = new Set();
  const seen = new Set();

  for (const qId of askedQuestionIds) {
    if (seen.has(qId)) continue;
    const q = byId.get(qId);
    if (!q || !isQuestionUnlocked(q, flags)) continue;
    seen.add(qId);
    for (const flag of q.unlocksFlags || []) {
      flags.add(flag);
    }
  }
  return flags;
}

function stableNeutralKey(q) {
  // Deterministic FNV-1a + Murmur3 avalanche hash so newly unlocked Layer 2
  // questions blend unpredictably into the list with zero positional telegraphing.
  let h = 2166136261;
  const s = `${q.id || ""}|${q.text || ""}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function getAvailableQuestions(
  scenario,
  stakeholderId,
  askedQuestionIds,
  sortLayer2First = true
) {
  const askedSet = new Set(askedQuestionIds);
  const flags = getUnlockedFlags(scenario, askedQuestionIds);

  const list = scenario.questions.filter(
    (q) =>
      q.stakeholderId === stakeholderId &&
      !askedSet.has(q.id) &&
      isQuestionUnlocked(q, flags)
  );

  if (sortLayer2First) {
    return list.sort((a, b) => b.layer - a.layer);
  }
  return list.sort((a, b) => stableNeutralKey(a) - stableNeutralKey(b));
}

export function getNewlyUnlockedQuestions(scenario, previousAskedIds, newQuestionId) {
  const prevFlags = getUnlockedFlags(scenario, previousAskedIds);
  const nextAsked = [...previousAskedIds, newQuestionId];
  const nextFlags = getUnlockedFlags(scenario, nextAsked);
  const nextAskedSet = new Set(nextAsked);

  return scenario.questions.filter(
    (q) =>
      q.layer === 2 &&
      !nextAskedSet.has(q.id) &&
      !isQuestionUnlocked(q, prevFlags) &&
      isQuestionUnlocked(q, nextFlags)
  );
}

export function evaluateSession(scenario, askedQuestionIds) {
  const byId = new Map(scenario.questions.map((q) => [q.id, q]));
  const maxTurns = scenario.timing?.maxTurns ?? 14;
  const boundedTurns = askedQuestionIds.slice(0, maxTurns);

  const rapportByStakeholder = {};
  const turnsByStakeholder = {};
  for (const s of scenario.stakeholders) {
    rapportByStakeholder[s.id] = clamp(s.initialRapport ?? 50, 0, 100);
    turnsByStakeholder[s.id] = 0;
  }

  const spinCounts = { S: 0, P: 0, I: 0, N: 0 };
  const bantSet = new Set();
  const constraintSet = new Set();
  const seen = new Set();
  const activeFlags = new Set();

  let rawDepth = 0;
  let rawQual = 0;
  let rawConduct = 0;
  let layer2AskedCount = 0;
  let trapCount = 0;
  let diminishedSituationCount = 0;
  let sequenceIntegrityValid = true;

  for (const qId of boundedTurns) {
    const q = byId.get(qId);
    if (!q || seen.has(qId) || !isQuestionUnlocked(q, activeFlags)) {
      sequenceIntegrityValid = false;
      continue;
    }

    seen.add(qId);
    for (const flag of q.unlocksFlags || []) {
      activeFlags.add(flag);
    }

    turnsByStakeholder[q.stakeholderId] = (turnsByStakeholder[q.stakeholderId] ?? 0) + 1;

    const currentRapport = rapportByStakeholder[q.stakeholderId] ?? 50;
    rapportByStakeholder[q.stakeholderId] = clamp(
      currentRapport + (q.evaluation.rapportDelta ?? 0),
      0,
      100
    );

    if (q.layer === 2) layer2AskedCount += 1;
    if (q.evaluation.isTrap) trapCount += 1;

    let depthPts = q.evaluation.points.discoveryDepth ?? 0;
    const spin = q.evaluation.spin;
    if (spin && spin !== "NONE" && spin in spinCounts) {
      spinCounts[spin] += 1;
      if (spin === "S") {
        const cap = scenario.scoring.situationSoftCap ?? 3;
        if (spinCounts.S === cap + 1) {
          depthPts = depthPts * 0.5;
          diminishedSituationCount += 1;
        } else if (spinCounts.S > cap + 1) {
          depthPts = 0;
          diminishedSituationCount += 1;
        }
      }
    }

    if (q.evaluation.bant && q.evaluation.bant !== "NONE") {
      bantSet.add(q.evaluation.bant);
    }
    if (q.evaluation.constraint && q.evaluation.constraint !== "NONE") {
      constraintSet.add(q.evaluation.constraint);
    }

    rawDepth += depthPts;
    rawQual += q.evaluation.points.qualification ?? 0;
    rawConduct += q.evaluation.points.discipline ?? 0;
  }

  const minPerStakeholder = Math.max(1, scenario.scoring.minQuestionsPerStakeholder ?? 2);
  let coverageBonus = 0;
  for (const s of scenario.stakeholders) {
    const count = turnsByStakeholder[s.id] ?? 0;
    if (count >= minPerStakeholder) {
      coverageBonus += 2;
    } else if (count >= 1) {
      coverageBonus += 1;
    }
  }

  let alienationPenalty = 0;
  for (const s of scenario.stakeholders) {
    if ((rapportByStakeholder[s.id] ?? 50) < 35) {
      alienationPenalty += 2;
    }
  }

  const layer2UnlockedCount = scenario.questions.filter(
    (q) => q.layer === 2 && isQuestionUnlocked(q, activeFlags)
  ).length;

  const discoveryDepth = round1(clamp(rawDepth, 0, scenario.scoring.maxDiscoveryDepth));
  const qualification = round1(clamp(rawQual, 0, scenario.scoring.maxQualification));
  const discipline = round1(
    clamp(rawConduct + coverageBonus - alienationPenalty, 0, scenario.scoring.maxDiscipline)
  );

  const totalAuto = round1(discoveryDepth + qualification + discipline);
  const maxTotalAuto =
    scenario.scoring.maxDiscoveryDepth +
    scenario.scoring.maxQualification +
    scenario.scoring.maxDiscipline;

  return {
    discoveryDepth,
    maxDiscoveryDepth: scenario.scoring.maxDiscoveryDepth,
    qualification,
    maxQualification: scenario.scoring.maxQualification,
    discipline,
    maxDiscipline: scenario.scoring.maxDiscipline,
    totalAuto,
    maxTotalAuto,
    rapportByStakeholder,
    turnsByStakeholder,
    spinCounts,
    bantCovered: Array.from(bantSet),
    constraintsCovered: Array.from(constraintSet),
    layer2UnlockedCount,
    layer2AskedCount,
    trapCount,
    diminishedSituationCount,
    sequenceIntegrityValid,
  };
}
