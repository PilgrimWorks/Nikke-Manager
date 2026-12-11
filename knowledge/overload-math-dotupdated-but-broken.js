/*
NIKKE Overload reroll math, September 17, 2026 rules.
Load as a plain script. Exposes globalThis.NikkeOverloadMath; no network or dependencies.
This is the probability core, not a replacement for a UI's verdict or damage model.

const math = NikkeOverloadMath;
const result = math.quote({
  action: "reset",
  lines: [{ stat: "Max Ammo", val: 31.95 }, null, null],
  targets: [{ stat: "Max Ammo", minValue: 36.06 }],
  budget: 12
});
// result.probability = 0.863636... ; result.modulesPerAttempt = 1.

Inputs: three indexed entries (slot 1 is index 0), each null or {stat, tier|val, locked}.
Use locked:true only for existing permanent locks. To plan additional locks, use lockSlots
(array of zero-based indices). New locks modeled as permanent; no Custom Lock Keys.
Targets support {stat, minTier| minValue, slot?}; minHits defaults to all targets.
Actions: "initial", "change", "reset". Initial is one attempt at guaranteed T11 per
generated line. Existing unlocked types are eligible again on Change Effects.
repeat: "exclude" (default, stated rule), or "allow" for sensitivity / old rules.
For reset, locked lines and blanks are unchanged. Exact repeat is same slot + same
effect + same numeric value, not merely the same tier number on a different effect.
Probability model assumes independent slot appearances and tier draws, weighted
effects sampled without replacement. Costs assume rejecting all misses; changing
the kept result or lock plan means recalculating. No multi-stage strategy or DPS claim.
Official notes: https://nikke.hotcool.tw/News_detail-223
*/
(() => {
'use strict';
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

// Base % chance for each stat to appear on a line (sums to 100)
// When a stat is already on the piece, the pool renormalizes across remaining stats
const STAT_BASE_CHANCE = {
  'ATK': 10, 'Ele Dmg': 10, 'Max Ammo': 12,
  'Charge Spd': 12, 'Charge Dmg': 12, 'Crit Rate': 12,
  'Crit Dmg': 10, 'Hit Rate': 12, 'DEF': 10,
};



const ALIASES = {
  'Elemental Damage': 'Ele Dmg', 'Elemental Dmg': 'Ele Dmg',
  'Critical Damage': 'Crit Dmg', 'Critical Dmg': 'Crit Dmg',
  'Critical Rate': 'Crit Rate', 'Charge Speed': 'Charge Spd','Charge Damage': 'Charge Dmg'
};
const names = Object.keys(STAT_BASE_CHANCE);
const lockFees = [2, 3];
const statName = s => {
  const key = String(s).trim();
  const stat = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
  if (!Object.hasOwn(STAT_BASE_CHANCE, stat)) throw new RangeError('Unknown OL effect: ' + key);
  return stat;
};
const validTier = t => Number.isInteger(t) && t >= 1 && t <= 15;
function slotsFrom(input) {
  if (!Array.isArray(input) || input.length !== 3) throw new RangeError('Provide exactly three line positions.');
  const seen = new Set();
  return Array.from(input, l => {
    if (!l?.stat) {
      if (l?.locked) throw new RangeError('Cannot lock a blank.');
      return null;
    }
    const stat = statName(l.stat);
    if (seen.has(stat)) throw new RangeError('Duplicate current effect on one piece: ' + stat);
    seen.add(stat);
    const tier = l.tier == null
      ? TIER_TABLE[stat].findIndex(v => Math.abs(v - Number(String(l.val).replace(/%$/, ''))) < 0.005) + 1
      : Number(l.tier);
    if (!validTier(tier)) throw new RangeError('Unknown current tier for ' + stat + '; enter its exact displayed value or tier.');
    return {stat, tier, locked: Boolean(l.locked)};
  });
}
function tierWeights(previousTier = null, repeat = 'exclude') {
  if (!['exclude','allow'].includes(repeat)) throw new RangeError('Unknown repeat mode.');
  if (previousTier !== null && !validTier(previousTier)) throw new RangeError('Invalid previous tier.');
  const banned = repeat === 'exclude' ? previousTier : null;
  const total = 100 - (banned === null ? 0 : TIER_PROB[banned]);
  return TIER_PROB.map((w,t) => t === banned ? 0 : w / total);
}
function quote({action, lines, targets, minHits, budget, lockSlots = [], repeat = 'exclude'}) {
  if (!['initial','change','reset'].includes(action)) throw new RangeError('Unknown action.');
  tierWeights(null, repeat);
  const current = slotsFrom(lines);
  if (!Array.isArray(targets) || !targets.length || targets.length > 12) throw new RangeError('Provide 1–12 targets.');
  const goals = targets.map(g => {
    const stat = statName(g.stat);
    const slot = g.slot == null ? null : Number(g.slot);
    if (slot !== null && ![0,1,2].includes(slot)) throw new RangeError('Target slot must be a zero-based index (0–2).');
    if (g.minTier != null && !validTier(Number(g.minTier))) throw new RangeError('Invalid target tier.');
    const minValue = g.minValue == null ? null : Number(g.minValue);
    if (minValue !== null && (!Number.isFinite(minValue) || minValue < 0)) throw new RangeError('Invalid target value.');
    const threshold = minValue === null ? 1 : TIER_TABLE[stat].findIndex(v => v + 1e-9 >= minValue) + 1 || 16;
    return {stat,slot,minTier:Math.max(Number(g.minTier ?? 1),threshold)};
  });
  const unique = new Set();
  for (const g of goals) {
    const key = g.stat + ':' + (g.slot ?? '*');
    if (unique.has(key)) throw new RangeError('Combine duplicate goals into one.');
    unique.add(key);
    // Do not let the same rolled effect count toward two separate hits.
    if (goals.some(h => h !== g && h.stat === g.stat && (h.slot === null || g.slot === null))) {
      throw new RangeError('Do not mix any-slot and fixed-slot targets for the same effect.');
    }
  }
  const needed = minHits ?? goals.length;
  if (!Number.isInteger(needed) || needed < 1 || needed > goals.length) throw new RangeError('Invalid minHits.');
  if (budget != null && (!Number.isInteger(budget) || budget < 0)) throw new RangeError('Budget must be nonnegative whole modules.');
  if (action === 'initial' && (current.some(Boolean) || lockSlots.length)) throw new RangeError('First Overload requires an unmodified piece.');
  const fixed = new Set(current.flatMap((l,i) => l?.locked ? [i] : []));
  const existingLocks = fixed.size;
  if (!Array.isArray(lockSlots)) throw new RangeError('lockSlots must be an array.');
  for (const i of lockSlots) {
    if (![0,1,2].includes(i) || !current[i]) throw new RangeError('Cannot lock a blank or invalid position.');
    fixed.add(i);
  }
  if (fixed.size > 2) throw new RangeError('At most two lines may be locked for a reroll.');
  const firstLockModules = lockFees.slice(existingLocks,fixed.size).reduce((a,b) => a+b,0);
  const modulesPerAttempt = 1 + fixed.size;
  const used = new Set([...fixed].map(i => current[i].stat));
  const tierBySlot = current.map(l => tierWeights(l?.tier ?? null,repeat));
  const base = tierWeights(null,repeat);
  const hit = (i,stat,tier) => Number(goals.some(g => g.stat === stat && (g.slot === null || g.slot === i) && tier >= g.minTier));
  const metNow = current.reduce((n,l,i) => n+(l ? hit(i,l.stat,l.tier) : 0),0) >= needed;
  if (action === 'reset' && !current.some((l,i) => l && !fixed.has(i))) {
    throw new RangeError('No populated unlocked line can be reset.');
  }
  function probAtSlot(i, stat) {
    if (action === 'initial') return hit(i,stat,11);
    const weights = current[i]?.stat === stat ? tierBySlot[i] : base;
    return weights.reduce((sum,p,t) => sum + (hit(i,stat,t) ? p : 0),0);
  }
  function walk(i,hits) {
    if (hits >= needed) return 1;
    if (i === 3 || hits + (3-i) < needed) return 0;
    const handleStat = stat => {
      const p = probAtSlot(i,stat);
      return (p > 0 ? p * walk(i+1,hits+1) : 0) +
             (p < 1 ? (1-p) * walk(i+1,hits) : 0);
    };
    if (fixed.has(i)) return walk(i+1,hits+hit(i,current[i].stat,current[i].tier));
    if (action === 'reset') return current[i] ? handleStat(current[i].stat) : walk(i+1,hits);
    const pool = names.filter(s => !used.has(s));
    const denom = pool.reduce((sum,s) => sum+STAT_BASE_CHANCE[s],0);
    const appear = LINE_APPEAR[i];
    let p = (1-appear) * walk(i+1,hits);
    for (const stat of pool) {
      used.add(stat);
      p += appear * STAT_BASE_CHANCE[stat] / denom * handleStat(stat);
      used.delete(stat);
    }
    return p;
  }
  const probability = Math.min(1,Math.max(0,walk(0,0)));
  const followupTries = action === 'initial' || budget == null ? null :
    Math.max(0,Math.floor((budget-firstLockModules)/modulesPerAttempt));
  const budgetProbability = budget == null ? null : metNow ? 1 :
    action === 'initial' ? (budget >= 1 ? probability : 0) :
    followupTries === 0 ? 0 : probability === 1 ? 1 :
    -Math.expm1(followupTries * Math.log1p(-probability));
  return {probability, metNow, modulesPerAttempt, firstLockModules, budgetProbability,
    expectedModulesToHit: metNow ? 0 : action === 'initial' || probability === 0 ? null :
      firstLockModules + modulesPerAttempt / probability};
}
globalThis.NikkeOverloadMath = Object.freeze({quote,tierWeights});
})();
