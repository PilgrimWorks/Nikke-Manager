// ============================================================
//  OVERLOAD MATH — Tier tables, probabilities, verdict engine
//  All game math and recommendation logic lives here.
// ============================================================

// Stats whose values are expressed as percentages
const IS_PCT = new Set([
  'ATK', 'Ele Dmg', 'Charge Spd', 'Charge Dmg',
  'Crit Rate', 'Crit Dmg', 'Hit Rate', 'DEF', 'Max Ammo'
]);

// Prydwen minimum acceptable values per single line
// (based on community guides — lines below this are considered weak rolls)
const MIN_VAL = {
  'Ele Dmg': 19.35,
  'Max Ammo':         52.50,
  'ATK':               9.70,
  'Charge Spd':      4.04,
  'Hit Rate':          9.70,
};

// Exact % values per tier (T1–T15) for each stat
// Source: in-game probability table
const TIER_TABLE = {
  'Ele Dmg': [9.54,10.94,12.34,13.75,15.15,16.55,17.95,19.35,20.75,22.15,23.56,24.96,26.36,27.76,29.16],
  'Hit Rate':         [4.77,5.47,6.18,6.88,7.59,8.29,9.00,9.70,10.40,11.11,11.81,12.52,13.22,13.93,14.63],
  'Max Ammo':         [27.84,31.95,36.06,40.17,44.28,48.39,52.50,56.60,60.71,64.82,68.93,73.04,77.15,81.26,85.37],
  'ATK':              [4.77,5.47,6.18,6.88,7.59,8.29,9.00,9.70,10.40,11.11,11.81,12.52,13.22,13.93,14.63],
  'Charge Dmg':    [4.77,5.47,6.18,6.88,7.59,8.29,9.00,9.70,10.40,11.11,11.81,12.52,13.22,13.93,14.63],
  'Charge Spd':     [1.98,2.28,2.57,2.86,3.16,3.45,3.75,4.04,4.33,4.63,4.92,5.21,5.51,5.80,6.09],
  'Crit Rate':    [2.30,2.64,2.98,3.32,3.66,4.00,4.35,4.69,5.03,5.37,5.71,6.05,6.39,6.73,7.07],
  'Crit Dmg':  [6.64,7.62,8.60,9.58,10.56,11.54,12.52,13.50,14.48,15.46,16.44,17.42,18.40,19.38,20.36],
  'DEF':              [4.77,5.47,6.18,6.88,7.59,8.29,9.00,9.70,10.40,11.11,11.81,12.52,13.22,13.93,14.63],
};

// Probability that a stat roll lands in each tier
// T1–5: 12% each, T6–10: 7% each, T11–15: 1% each
// Index 0 unused; index 1 = T1, index 15 = T15
const TIER_PROB = [0, 12,12,12,12,12, 7,7,7,7,7, 1,1,1,1,1];

// Probability that a stat appears at all on each line
// Line 1 always has a stat; Line 2 = 50% chance; Line 3 = 30% chance
const LINE_APPEAR = [1.0, 0.5, 0.3];
const LINE_CHANCE_LABELS = ['100%', '50%', '30%'];
const LINE_CHANCE_CSS    = ['lc-100', 'lc-50', 'lc-30'];

// Base % chance for each stat to appear on a line (sums to 100)
// For Change Effects, locked effects and types already drawn are removed from the pool
const STAT_BASE_CHANCE = {
  'ATK': 10, 'Ele Dmg': 10, 'Max Ammo': 12,
  'Charge Spd': 12, 'Charge Dmg': 12, 'Crit Rate': 12,
  'Crit Dmg': 10, 'Hit Rate': 12, 'DEF': 10,
};


// ============================================================
//  PROBABILITY HELPERS
// ============================================================

/*
 * Probability of hitting targetTier or above on a single Reset Attributes roll.
 * Formula: sum of TIER_PROB[targetTier..15] / 100
 */
function probHitTargetTier(targetTier, previousTier) {
  const target = Number(targetTier);
  if (!Number.isInteger(target) || target < 1 || target > 15) return 0;
  const excluded = TIER_PROB[previousTier] || 0;
  const weight = TIER_PROB.slice(target).reduce((a, b) => a + b, 0);
  return (weight - (previousTier >= target ? excluded : 0)) / (100 - excluded);
}

/*
 * Detect the tier of a rolled value for a given stat.
 * Scans TIER_TABLE from T15 down and returns the first tier
 * whose threshold is <= the rolled value.
 */
function getTier(stat, val) {
  const thresholds = TIER_TABLE[normStat(stat)];
  if (!thresholds) return null;
  const v = parseFloat(val);
  if (!Number.isFinite(v) || v < thresholds[0] - 0.005 || v > thresholds[14] + 0.005) return null;
  for (let i = 14; i >= 0; i--) {
    if (v >= thresholds[i] - 0.005) return i + 1; // tier is 1-indexed
  }
  return null;
}

/*
 * Visual badge info for a given tier number.
 */
function tierBadgeInfo(tier) {
  if (!tier) return null;
  if (tier >= 15) return { label: 'T15', cls: 'tb-elite' };
  if (tier >= 12) return { label: `T${tier}`, cls: 'tb-high' };
  if (tier >= 6)  return { label: `T${tier}`,  cls: 'tb-mid'  };
  return { label: `T${tier}`, cls: 'tb-low' };
}

/*
 * Returns a normalized pool of stat probabilities, excluding stats already on the piece.
 * This is because no stat can appear twice on the same gear piece.
 *
 * usedStats: Set of stat names already present on this piece
 * Returns: { statName: normalizedFraction, ... }
 */
function remainingStatPool(usedStats) {
  let total = 0;
  const pool = {};
  const excluded = new Set([...usedStats].map(normStat));
  Object.keys(STAT_BASE_CHANCE).forEach(s => {
    if (!excluded.has(s)) {
      pool[s] = STAT_BASE_CHANCE[s];
      total  += STAT_BASE_CHANCE[s];
    }
  });
  const normalized = {};
  Object.entries(pool).forEach(([s, c]) => normalized[s] = c / total);
  return normalized;
}

/*
 * Given a normalized stat pool and a Nikke's priority list,
 * returns the fraction of the pool that consists of Essential/Ideal stats.
 */
function goodStatFraction(pool, nikke) {
  return nikke.priorities
    .filter(p => p.tier === 'Essential' || p.tier === 'Ideal')
    .reduce((sum, p) => sum + (pool[p.line] || pool[normStat(p.line)] || pool[STAT_ALIASES_REV[p.line]] || 0), 0);
}

/*
 * Given a normalized stat pool and a Nikke's priority list,
 * returns the fraction of the pool that consists of Passable stats.
 */
function passableStatFraction(pool, nikke) {
  return nikke.priorities
    .filter(p => p.tier === 'Passable')
    .reduce((sum, p) => sum + (pool[p.line] || pool[normStat(p.line)] || pool[STAT_ALIASES_REV[p.line]] || 0), 0);
}

/*
 * Probability that at least one of the given unlocked lines produces
 * a good stat in a single Change Effects roll.
 */
function pAtLeastOneGood(unlockedLines, goodFrac) {
  let pNone = 1;
  unlockedLines.forEach(l => { pNone *= (1 - l.appear * goodFrac); });
  return 1 - pNone;
}

/*
 * Rock cost per roll = number of locked lines + 1.
 */
function rocksPerRoll(lockedCount) {
  return lockedCount + 1;
}

/*
 * Expected rocks to land a good stat via Change Effects.
 */
function estChangeEffectsRocks(unlockedLines, goodFrac, lockedCount) {
  if (!unlockedLines.length) return 0;
  const p = pAtLeastOneGood(unlockedLines, goodFrac);
  if (p <= 0) return 999;
  return Math.round(1 / p) * rocksPerRoll(lockedCount);
}

/*
 * Expected rocks to get N good unlocked lines to targetTier+ via Reset Attributes.
 */
function estResetAttributesRocks(goodUnlockedCount, startLockedCount, targetTierProb) {
  let rocks = 0;
  let lockedCount = startLockedCount;
  let remaining = goodUnlockedCount;
  while (remaining > 0) {
    const p = 1 - Math.pow(1 - targetTierProb, remaining);
    rocks += Math.round(1 / p) * rocksPerRoll(lockedCount);
    lockedCount++;
    remaining--;
  }
  return rocks;
}

/*
 * Expected value of a stat when hitting targetTier or above.
 * Weighted average of tier values from targetTier..15, weighted by TIER_PROB.
 */
function expectedValAtTarget(stat, targetTier) {
  const thresholds = TIER_TABLE[normStat(stat)];
  if (!thresholds) return 0;
  let weightedSum = 0, totalProb = 0;
  for (let t = targetTier; t <= 15; t++) {
    weightedSum += thresholds[t - 1] * TIER_PROB[t];
    totalProb += TIER_PROB[t];
  }
  return totalProb > 0 ? weightedSum / totalProb : 0;
}

/*
 * Expected value of a stat across ALL tiers (T1-T15), weighted by TIER_PROB.
 * This is what you expect from a fresh Change Effects roll — any tier can appear.
 */
function expectedValAnyTier(stat) {
  const thresholds = TIER_TABLE[normStat(stat)];
  if (!thresholds) return 0;
  let weightedSum = 0, totalProb = 0;
  for (let t = 1; t <= 15; t++) {
    weightedSum += thresholds[t - 1] * TIER_PROB[t];
    totalProb += TIER_PROB[t];
  }
  return totalProb > 0 ? weightedSum / totalProb : 0;
}

/*
 * Expected value gain from Reset Attributes on a line.
 */
function resetGain(stat, currentVal, targetTier) {
  if (stat === 'Ele Dmg' && !state.elementalBoss) return 0;
  const expected = expectedValAtTarget(stat, targetTier);
  const current = parseFloat(currentVal) || 0;
  return Math.max(0, expected - current);
}

/*
 * Expected value gain from Change Effects (landing a new good stat).
 * Uses the weighted average across all good stats in the pool,
 * assuming the new line will land at the average tier (weighted by TIER_PROB).
 * targetTier is the minimum acceptable tier for the nikke's priorities.
 * Excludes Ele Dmg from gain calculation if elementalBoss is off.
 */
function changeEffectsGain(nikke, pool, currentLines, sacrificedLines) {
  const goodPrios = nikke.priorities.filter(p => p.tier === 'Essential' || p.tier === 'Ideal');
  if (!goodPrios.length) return { stat: '—', gain: 0, loss: 0, net: 0 };

  // Count how many of each stat already exist across ALL gear (excluding sacrificed lines on this piece)
  const statCountAcrossGear = {};
  SLOTS.forEach(s => {
    nikke.gear[s].lines.forEach(l => {
      if (l.stat) statCountAcrossGear[l.stat] = (statCountAcrossGear[l.stat] || 0) + 1;
    });
  });
  // Subtract sacrificed lines (they're being given up)
  if (sacrificedLines) {
    sacrificedLines.forEach(l => {
      if (l.stat && statCountAcrossGear[l.stat]) statCountAcrossGear[l.stat]--;
    });
  }

  // Calculate the LOSS from sacrificing good lines (weighted by stat DPS value)
  let totalLoss = 0;
  let totalLossRaw = 0;
  if (sacrificedLines && sacrificedLines.length) {
    sacrificedLines.forEach(l => {
      if (!l.stat || !l.val) return;
      const cls = classifyLine(l.stat, nikke);
      if (!isGoodLine(cls)) return;
      const currentVal = parseFloat(l.val) || 0;
      if (currentVal <= 0) return;
      const comebackFrac = pool[l.stat] || 0;
      const evIfBack = expectedValAnyTier(l.stat);
      const numSacLines = sacrificedLines.length;
      const avgAppear = sacrificedLines.reduce((s, sl) => s + (LINE_APPEAR[sl.idx !== undefined ? sl.idx : 0] || 0.6), 0) / numSacLines;
      const pComeBack = 1 - Math.pow(1 - comebackFrac * avgAppear, numSacLines);
      let effectiveLoss = currentVal - (pComeBack * evIfBack);
      if (l.stat === 'Ele Dmg' && !state.elementalBoss) effectiveLoss = 0;
      if (effectiveLoss > 0) {
        const statWeight = getStatDmgWeight(l.stat, nikke.name, nikke) || 0.01;
        totalLoss += effectiveLoss * statWeight;
        totalLossRaw += effectiveLoss;
      }
    });
  }

  // Calculate the GAIN from landing a new good stat (weighted by stat DPS value)
  let totalPoolWeight = 0, weightedGainDps = 0;
  const gains = [];
  // Build set of stats being sacrificed so we don't count them as "existing"
  const sacrificedStats = new Set();
  if (sacrificedLines) {
    sacrificedLines.forEach(l => { if (l.stat) sacrificedStats.add(l.stat); });
  }
  goodPrios.forEach(p => {
    const w = pool[p.line] || 0;
    if (w <= 0) return;
    const needed = parseInt(p.count) || 1;
    const have = statCountAcrossGear[p.line] || 0;
    if (have >= needed) return;
    const ev = expectedValAnyTier(p.line);
    // If this stat is on the current piece but being sacrificed, treat current as 0
    const existing = currentLines.find(l => l.stat === p.line);
    const current = (existing && !sacrificedStats.has(p.line)) ? (parseFloat(existing.val) || 0) : 0;
    let gain = Math.max(0, ev - current);
    if (p.line === 'Ele Dmg' && !state.elementalBoss) gain = 0;
    const dmgW = getStatDmgWeight(p.line, nikke.name, nikke) || 0.01;
    gains.push({ stat: p.line, gain, weight: w, dmgW });
    totalPoolWeight += w;
    weightedGainDps += gain * w * dmgW;
  });
  if (totalPoolWeight <= 0) return { stat: '—', gain: 0, loss: totalLossRaw, net: -totalLossRaw };

  gains.sort((a, b) => (b.weight * b.dmgW) - (a.weight * a.dmgW));
  const grossGain = gains.reduce((s, g) => s + g.gain * g.weight, 0) / totalPoolWeight;
  const net = grossGain - totalLossRaw;
  const grossGainDps = weightedGainDps / totalPoolWeight;
  const netDps = grossGainDps - totalLoss;
  return { stat: gains[0].stat, gain: grossGain, loss: totalLossRaw, net, netDps, gains };
}


// ============================================================
//  LINE CLASSIFICATION
// ============================================================

// Normalize stat names to the short forms used in ALL_LINES. Handles both the
// legacy full names ("Elemental Damage") and the previous canonical forms
// ("Elemental Dmg", "Critical Rate", …) so old saved/imported data still matches.
const STAT_ALIASES = {
  'Elemental Damage': 'Ele Dmg',
  'Elemental Dmg': 'Ele Dmg',
  'Critical Damage': 'Crit Dmg',
  'Critical Dmg': 'Crit Dmg',
  'Critical Rate': 'Crit Rate',
  'Charge Speed': 'Charge Spd',
  'Charge Damage': 'Charge Dmg',
};
const STAT_ALIASES_REV = {
  'Ele Dmg': 'Elemental Damage',
  'Crit Dmg': 'Critical Damage',
  'Charge Dmg': 'Charge Damage',
};
function normStat(s) {
  // Normalize to the short form used in ALL_LINES
  if (typeof s !== 'string') return s;
  const name = s.trim();
  return Object.hasOwn(STAT_ALIASES, name) ? STAT_ALIASES[name] : name;
}

function classifyLine(stat, nikke) {
  if (!stat) return null;
  const normalized = normStat(stat);
  if (ALWAYS_TRASH.has(normalized)) return 'trash';
  const p = nikke.priorities.find(p => normStat(p.line) === normalized);
  if (!p) return 'unset';
  return p.tier.toLowerCase(); // 'essential', 'ideal', 'passable'
}

function getTargetTier(stat, nikke) {
  const normalized = normStat(stat);
  const p = nikke.priorities.find(p => normStat(p.line) === normalized);
  return p ? parseInt(p.targetTier) || 11 : 11;
}

function isAtTarget(stat, val, nikke) {
  const tier = getTier(stat, val);
  if (!tier) return false;
  return tier >= getTargetTier(stat, nikke);
}

function isAboveMinVal(stat, val) {
  stat = normStat(stat);
  if (!(stat in MIN_VAL)) return true;
  const v = parseFloat(val);
  if (isNaN(v)) return false;
  return v >= MIN_VAL[stat];
}

function isGoodLine(cls) {
  return cls === 'essential' || cls === 'ideal';
}

// Format a list of stat names for prose: "ATK", "ATK or Ele Dmg",
// "ATK, Crit Dmg or Ele Dmg". Used in the plain-English reroll steps.
function statsOrLabel(names) {
  const arr = [...new Set((names || []).filter(Boolean))];
  if (!arr.length) return 'a good stat';
  if (arr.length === 1) return arr[0];
  if (arr.length === 2) return `${arr[0]} or ${arr[1]}`;
  return `${arr.slice(0, -1).join(', ')} or ${arr[arr.length - 1]}`;
}


// ============================================================
//  VERDICT ENGINE (whole-build targets; fixed-policy odds)
//  Produces a recommendation object for a single gear slot.
// ============================================================

// September repeat rule: only the same type AND same value in the same
// unlocked slot is excluded. The type can return; locked types cannot repeat.
// Model slot appearances as independent and populated types as draws without
// replacement. All cost estimates assume rejecting the entire failed offer.
function olOfferOdds(lines, locks, action, required, bonuses) {
  const initial = action === 'initial';
  const reset = action === 'reset';
  const names = Object.keys(STAT_BASE_CHANCE);
  const used = new Set(locks.map(i => lines[i].stat));
  const weightAt = (i, stat, tier) => initial
    ? Number(tier <= 11)
    : probHitTargetTier(tier, lines[i]?.stat === stat ? lines[i].exactTier : undefined);

  function walk(i, improved) {
    if (i === 3) return Number(improved);
    const need = required.find(g => g.slot === i);
    function withStat(stat) {
      if (need && need.stat !== stat) return 0;
      const floor = need?.minTier || 1;
      const goal = !improved && bonuses.find(g => g.stat === stat && (g.slot == null || g.slot === i));
      const ok = weightAt(i, stat, floor);
      if (ok <= 0) return 0;
      if (!goal) return ok * walk(i + 1, improved);
      const hit = weightAt(i, stat, Math.max(floor, goal.minTier));
      return hit * walk(i + 1, true) + Math.max(0, ok - hit) * walk(i + 1, false);
    }
    if (locks.includes(i)) return walk(i + 1, improved);
    if (reset) return lines[i].stat ? withStat(lines[i].stat) : need ? 0 : walk(i + 1, improved);
    const pool = names.filter(s => !used.has(s));
    const total = pool.reduce((sum, s) => sum + STAT_BASE_CHANCE[s], 0);
    const appear = LINE_APPEAR[i];
    let probability = !need && appear < 1 ? (1 - appear) * walk(i + 1, improved) : 0;
    for (const stat of pool) {
      if (need && stat !== need.stat) continue;
      used.add(stat);
      probability += appear * STAT_BASE_CHANCE[stat] / total * withStat(stat);
      used.delete(stat);
    }
    return probability;
  }
  return Math.max(0, Math.min(1, walk(0, false)));
}

function getVerdict(nikke, slot) {
  const source = nikke?.gear?.[slot]?.lines;
  if (!Array.isArray(source) || !nikke.priorities?.length) return null;
  const readLines = raw => Array.from({length: 3}, (_, i) => {
    const l = raw?.[i] || {};
    const stat = normStat(l.stat);
    const tier = getTier(stat, l.val);
    const exactTier = tier && Math.abs(parseFloat(l.val) - TIER_TABLE[stat][tier - 1]) < 0.005 ? tier : null;
    return {stat, tier, exactTier, idx:i, locked:Boolean(stat && l.locked)};
  });
  const lines = readLines(source);
  const fresh = lines.every(l => !l.stat);
  const keep = message => ({
    label:'Keep', action:'Keep', cls:'v-keep', rocks:0,
    gain:'', dpsGain:0, simpleSteps:[message], steps:[message],
  });
  const priorities = new Map();
  const prioritiesRank = {essential:2, ideal:1};
  for (const p of nikke.priorities) {
    const stat = normStat(p.line);
    const kind = String(p.tier).toLowerCase();
    if (!Object.hasOwn(STAT_BASE_CHANCE, stat) || !prioritiesRank[kind]) continue;
    if (stat === 'Ele Dmg' && typeof state !== 'undefined' && state.elementalBoss === false) continue;
    const rank = prioritiesRank[kind];
    const count = Math.max(1, Math.min(4, parseInt(p.count, 10) || 1));
    const tier = Math.max(1, Math.min(15, parseInt(p.targetTier, 10) || 11));
    const old = priorities.get(stat);
    priorities.set(stat, {stat, count:Math.max(count, old?.count || 0),
      minTier:Math.max(tier, old?.minTier || 0), rank:Math.max(rank, old?.rank || 0)});
  }
  if (!priorities.size) return fresh ? null : keep('No active Essential or Ideal target for this piece.');
  const seen = new Set();
  if (lines.some(l => {
    if (!l.stat) return false;
    if (!Object.hasOwn(STAT_BASE_CHANCE, l.stat) || !l.exactTier || seen.has(l.stat)) return true;
    seen.add(l.stat);
    return false;
  })) {
    return keep('Check the imported stat names and exact displayed values before rerolling.');
  }
  const counts = new Map();
  for (const [piece, gear] of Object.entries(nikke.gear)) {
    for (const l of (piece === String(slot) ? lines : readLines(gear?.lines))) {
      if (!l.stat) continue;
      if (!counts.has(l.stat)) counts.set(l.stat, []);
      counts.get(l.stat).push(l.tier || 0);
    }
  }
  const stored = lines.filter(l => l.locked).map(l => l.idx);
  const protectedLines = lines.filter(l => priorities.has(l.stat));
  const inPiece = new Set(lines.map(l => l.stat));
  const missing = [...priorities.values()].filter(p => (counts.get(p.stat)?.length || 0) < p.count && !inPiece.has(p.stat));
  const resetGoals = protectedLines.flatMap(l => {
    const p = priorities.get(l.stat);
    // Match the build panel's aggregate value target using the best N copies.
    // A higher roll can make up for one lower roll on a different piece.
    const present = counts.get(l.stat) || [];
    const table = TIER_TABLE[l.stat];
    const best = [...present].sort((a,b) => b-a).slice(0,p.count);
    const total = best.reduce((sum,t) => sum + (table[t-1] || 0),0);
    const met = best.length >= p.count && total + 1e-8 >= p.count * table[p.minTier-1];
    return l.tier < p.minTier && !met ? [{...p, slot:l.idx}] : [];
  });
  const percent = p => (p * 100).toFixed(p >= .1 ? 1 : 2).replace(/\.0+$/, '') + '%';
  // DPS-weighted value gained if the plan succeeds. Feeds the Dmg / Eff columns.
  // Change Effects: new line at any tier. Reset: expected value at/above the target tier minus the current value.
  // A reset of an existing Max Ammo line must not count that line itself against the
  // diminishing-returns multiplier, so only the other Max Ammo lines are counted.
  const weightFor = (stat, replacing) => {
    if (!(replacing && stat === 'Max Ammo')) return getStatDmgWeight(stat, nikke.name, nikke) || 0.01;
    const base = getStatDmgWeight(stat, nikke.name, {weapon: nikke.weapon});
    const mult = getAmmoDiminish();
    const others = Math.max(0, countAmmoLines(nikke) - 1);
    return (base * (others < mult.length ? mult[others] : mult[mult.length - 1])) || 0.01;
  };
  const dpsFor = (stat, gain, replacing = false) => Math.max(0, gain) * weightFor(stat, replacing);
  const gainOf = (aimReset, goals) => {
    const parts = goals.map(g => {
      const cur = aimReset && lines[g.slot]?.tier ? TIER_TABLE[g.stat][lines[g.slot].tier - 1] : 0;
      const value = Math.max(0, (aimReset ? expectedValAtTarget(g.stat, g.minTier) : expectedValAnyTier(g.stat)) - cur);
      return {stat:g.stat, value, dps:dpsFor(g.stat, value, aimReset)};
    }).filter(g => g.value > 0);
    return {
      text: parts.map(g => `${g.stat} +${g.value.toFixed(2)}%`).join(' or '),
      dps: parts.length ? parts.reduce((a, g) => a + g.dps, 0) / parts.length : 0,
    };
  };
  if (fresh) {
    if (!missing.length) return keep('Active build targets are already covered; no Overload spend recommended here.');
    const goals = missing.map(g => ({...g,minTier:1}));
    const odds = olOfferOdds(lines, [], 'initial', [], goals);
    const label = statsOrLabel(goals.map(g => g.stat));
    const simpleSteps = ['Overload once (1 Custom Module). Generated lines start at T11.', 'Check the result before committing more modules.'];
    // Every generated line starts at T11; scale by the odds because this is a single attempt.
    const first = goals.map(g => ({stat:g.stat, value:TIER_TABLE[g.stat][10]}));
    const best = first.reduce((m, g) => Math.max(m, dpsFor(g.stat, g.value)), 0);
    return {label:'First Overload', action:'Start rolling', cls:'v-ok', rocks:1,
      gain:first.map(g => `${g.stat} +${g.value.toFixed(2)}%`).join(' or '), dpsGain:best * odds,
      probability:odds, modulesPerAttempt:1, firstLockModules:0,
      simpleSteps:[...simpleSteps, `${percent(odds)} to roll ${label} at T11 on this first Overload.`],
      steps:[...simpleSteps, `${percent(odds)} to roll ${label} at T11 on this first Overload.`]};
  }
  function makePlan(action, lockSlots, goals) {
    const lockSet = new Set(lockSlots);
    const aimReset = action === 'reset';
    if (lockSlots.length > 2) return null;
    const required = protectedLines.filter(l => !lockSet.has(l.idx))
      .map(l => ({slot:l.idx, stat:l.stat, minTier:l.tier}));
    const feasible = goals.filter(g => aimReset ? !lockSet.has(g.slot) : !inPiece.has(g.stat))
      .map(g => aimReset ? g : {...g,minTier:1});
    if (!feasible.length) return null;
    const odds = olOfferOdds(lines, lockSlots, action, required, feasible);
    if (odds <= 0) return null;
    const existing = stored.filter(i => lockSet.has(i)).length;
    const fees = [2,3].slice(existing,lockSlots.length).reduce((a,b) => a+b,0);
    const per = rocksPerRoll(lockSlots.length);
    const mean = fees + per / odds;
    const add = lockSlots.filter(i => !stored.includes(i));
    const remove = stored.filter(i => !lockSet.has(i));
    const lineList = indices => indices.map(i => `line ${i + 1} (${lines[i].stat})`).join(' and ');
    const target = aimReset
      ? feasible.map(g => `${g.stat} on line ${g.slot + 1} at T${g.minTier}+`).join(' or ')
      : statsOrLabel(feasible.map(g => g.stat));
    const unprotected = aimReset ? [] : lines.filter(l => l.stat && !lockSet.has(l.idx) && !priorities.has(l.stat));
    const simpleSteps = [
      ...(remove.length ? [`Unlock ${lineList(remove)}.`] : []),
      ...(add.length ? [`Lock ${lineList(add)} (${fees} extra modules on the first roll).`] : []),
      aimReset ? `Reset Attributes. Accept only if you hit ${target}.`
        : `Change Effects. Accept only if ${target} appears on an unlocked line (any tier).`,
      ...(unprotected.length ? [`The offer can replace ${lineList(unprotected.map(l => l.idx))}.`] : []),
      ...(required.length ? [`Also keep ${required.map(g => `line ${g.slot + 1} ${g.stat} at T${g.minTier}+`).join(' and ')}; otherwise reject the whole offer.`]
        : ['Reject any offer that misses the target.']),
      `${percent(odds)} per attempt · ${per} modules per attempt${fees ? ` + ${fees} for new locks on the first roll` : ''}.`,
    ];
    const prefix = [...(remove.length ? ['Unlock'] : []), ...(add.length ? [`Lock ${add.length}`] : [])].join(' + ');
    const title = (prefix ? prefix + ' + ' : '') + (aimReset ? 'Reset Attributes' : 'Change Effects');
    const planGain = gainOf(aimReset, feasible);
    const steps = [...simpleSteps,
      `Expected ${mean.toFixed(1)} modules under this keep/reject rule; not a guarantee.`,
      'Recheck the recommendation after accepting an offer. Gain shown is the average if the target lands.'];
    return {title, action:title, simpleSteps, steps, rocks:Math.round(mean), gain:planGain.text, dpsGain:planGain.dps,
      recommended:false, probability:odds, expectedModules:mean, modulesPerAttempt:per, firstLockModules:fees,
      targetStats:feasible.map(g => g.stat), targetRank:Math.max(...feasible.map(g => g.rank)),
      lockSlots:[...lockSlots], actionType:action};
  }
  // Keep deliberate existing locks except when a locked below-target effect
  // would otherwise have no reset route. Compare new locks with rejection-only protection.
  const candidates = [];
  for (const [action, goals] of [['change',missing],['reset',resetGoals]]) {
    if (!goals.length) continue;
    const pick = new Set([...stored, ...protectedLines.map(l => l.idx)]);
    const indices = [...pick].sort();
    const bestByGoal = new Map();
    for (let m=0; m < 1 << indices.length; m++) {
      const locks = indices.filter((_, j) => m & (1 << j));
      if (stored.some(i => !locks.includes(i) && (action !== 'reset' || !goals.some(g => g.slot === i)))) continue;
      // Quote Essential progress separately so a much easier Ideal roll cannot
      // be mislabeled as the cheap route to an Essential target.
      for (const rank of [...new Set(goals.map(g => g.rank))]) {
        const plan = makePlan(action, locks, goals.filter(g => g.rank === rank));
        if (!plan) continue;
        const old = bestByGoal.get(rank);
        if (!old || plan.expectedModules < old.expectedModules) bestByGoal.set(rank,plan);
      }
    }
    candidates.push(...bestByGoal.values());
  }
  if (!candidates.length) return keep(missing.length || resetGoals.length
    ? 'No feasible upgrade here with the current protections. Try a different piece first.'
    : 'No additional active build target can be improved on this piece.');
  candidates.sort((a,b) => b.targetRank - a.targetRank || a.expectedModules - b.expectedModules);
  const first = candidates[0];
  first.recommended = true;
  const cls = protectedLines.length ? 'v-ok' : 'v-reroll';
  const label = first.actionType === 'reset' ? 'Improve an existing priority line' : 'Add a missing build priority';
  return candidates.length === 1 ? {...first,label,cls} : {...first,label,cls,options:candidates};
}
