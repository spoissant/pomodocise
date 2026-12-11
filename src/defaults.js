// Default settings and the starter exercise list (seeded into the database on first run).

export const DEFAULT_SETTINGS = {
  focusMin: 25,
  breakMin: 5,
  longBreakMin: 15,
  longEvery: 4,          // every Nth pomodoro gets a long break (0 = never)
  startMode: 'now',      // now | at (one-off start time) | daily (repeating schedule)
  startTime: '09:00',
  endTime: '17:00',      // daily mode only
  days: [1, 2, 3, 4, 5], // daily mode only, 0 = Sunday
  autoNext: true,
  sound: true,
  soundStyle: 'silly',   // silly | gentle
  equipment: true,
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const int = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

export function cleanSettings(input = {}, base = DEFAULT_SETTINGS) {
  const v = { ...DEFAULT_SETTINGS, ...base, ...(input && typeof input === 'object' ? input : {}) };
  const D = DEFAULT_SETTINGS;
  const out = {
    focusMin: int(v.focusMin, 1, 180, D.focusMin),
    breakMin: int(v.breakMin, 1, 60, D.breakMin),
    longBreakMin: int(v.longBreakMin, 1, 90, D.longBreakMin),
    longEvery: int(v.longEvery, 0, 12, D.longEvery),
    startMode: ['now', 'at', 'daily'].includes(v.startMode) ? v.startMode : D.startMode,
    startTime: TIME.test(v.startTime) ? v.startTime : D.startTime,
    endTime: TIME.test(v.endTime) ? v.endTime : D.endTime,
    days: Array.isArray(v.days) ? [...new Set(v.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : D.days,
    autoNext: !!v.autoNext,
    sound: !!v.sound,
    soundStyle: v.soundStyle === 'gentle' ? 'gentle' : 'silly',
    equipment: !!v.equipment,
  };
  if (out.endTime <= out.startTime) out.endTime = '23:59';
  return out;
}

// unit: 'reps' | 'sec'.  timed: a time-trial (fixed task, you log how long it took, faster is better).
// label: a nicer word than "reps" (e.g. "jumps").  gear: needs equipment.
export const DEFAULT_EXERCISES = [
  { icon: '💪', name: 'Push-ups', unit: 'reps', min: 8, max: 20, tip: 'Chest to the floor, body in one line. Knees down is fine.' },
  { icon: '🏋️', name: 'Squats', unit: 'reps', min: 15, max: 30, tip: 'Weight on your heels, knees over toes, chest up.' },
  { icon: '🧱', name: 'Plank', unit: 'sec', min: 30, max: 60, tip: "Forearms down, glutes tight, don't let your hips sag." },
  { icon: '🦵', name: 'Alternating lunges', unit: 'reps', min: 12, max: 24, tip: 'Big step, back knee almost touches the floor.' },
  { icon: '🪑', name: 'Wall sit', unit: 'sec', min: 30, max: 60, tip: 'Back flat on the wall, thighs parallel to the floor.' },
  { icon: '🤸', name: 'Jumping jacks', unit: 'reps', min: 25, max: 50, tip: 'Land softly and keep a steady rhythm.' },
  { icon: '⛰️', name: 'Mountain climbers', unit: 'reps', min: 20, max: 40, tip: 'High plank, drive the knees to the chest. Count each leg.' },
  { icon: '🍑', name: 'Glute bridges', unit: 'reps', min: 15, max: 25, tip: 'Push through your heels and squeeze at the top.' },
  { icon: '🪜', name: 'Calf raises', unit: 'reps', min: 20, max: 40, tip: 'Slow up, slow down. Hold the desk if you need balance.' },
  { icon: '🪑', name: 'Chair dips', unit: 'reps', min: 8, max: 15, tip: 'Hands on the seat edge, elbows straight back.' },
  { icon: '🔥', name: 'Burpees', unit: 'reps', min: 5, max: 12, tip: 'Chest to the floor, then jump. Keep it controlled.' },
  { icon: '🐻', name: 'Bear hold', unit: 'sec', min: 20, max: 40, tip: 'On hands and toes, knees hovering 2 cm off the floor.' },
  { icon: '🏃', name: 'High knees', unit: 'sec', min: 30, max: 45, tip: 'Knees to hip height, pump your arms.' },
  { icon: '🧘', name: 'Desk push-ups', unit: 'reps', min: 15, max: 25, tip: 'Hands on the edge of a sturdy desk, body straight.' },
  { icon: '🦆', name: 'Side plank (each side)', unit: 'sec', min: 20, max: 40, tip: 'Stack your feet, lift your hips, breathe.' },
  { icon: '🧗', name: 'Pull-ups', unit: 'reps', min: 3, max: 10, gear: true, tip: 'Start from a full hang, chin over the bar, no kicking.' },
  { icon: '🙌', name: 'Chin-ups', unit: 'reps', min: 4, max: 10, gear: true, tip: 'Palms toward you, lead with the chest.' },
  { icon: '🦥', name: 'Dead hang', unit: 'sec', min: 20, max: 45, gear: true, tip: 'Shoulders active, not shrugged to your ears. Squeeze the bar.' },
  { icon: '🦿', name: 'Hanging knee raises', unit: 'reps', min: 8, max: 15, gear: true, tip: "Curl the pelvis up, don't swing." },
  { icon: '🅻', name: 'L-sit hold', unit: 'sec', min: 10, max: 25, gear: true, tip: 'Press down, lock the elbows, legs straight and level. Tuck if needed.' },
  { icon: '⬇️', name: 'Parallette dips', unit: 'reps', min: 6, max: 15, gear: true, tip: 'Lean slightly forward, go down until the upper arms are parallel.' },
  { icon: '🤲', name: 'Deep parallette push-ups', unit: 'reps', min: 8, max: 18, gear: true, tip: 'Go below hand level for the extra stretch, elbows tucked.' },
  { icon: '🐸', name: 'Frog stand', unit: 'sec', min: 15, max: 30, gear: true, tip: 'Knees on the triceps, lean forward until the feet get light.' },
  { icon: '🪢', name: 'Jump rope', unit: 'reps', min: 80, max: 150, gear: true, label: 'jumps', tip: 'Small hops on the balls of your feet, wrists do the turning. Count every jump.' },
  { icon: '🥊', name: 'Boxer skip', unit: 'reps', min: 60, max: 120, gear: true, label: 'jumps', tip: 'Shift weight foot to foot, light and bouncy like a boxer. Count every jump.' },
  { icon: '🚣', name: 'Rowing 500 m', unit: 'sec', min: 140, max: 200, gear: true, timed: true, tip: 'Steady start, build through the middle, empty the tank in the last 100 m. Use the stopwatch.' },
];

export function cleanExercise(x = {}, base = {}) {
  const v = { ...base, ...x };
  const name = String(v.name ?? '').trim().slice(0, 80);
  if (!name) throw Object.assign(new Error('An exercise needs a name'), { status: 400 });
  const unit = v.unit === 'sec' || v.timed ? 'sec' : 'reps';
  let min = int(v.min, 1, 100000, 10);
  let max = int(v.max, 1, 100000, min);
  if (max < min) [min, max] = [max, min];
  return {
    icon: String(v.icon ?? '').trim().slice(0, 16) || '🏃',
    name,
    unit,
    min,
    max,
    tip: String(v.tip ?? '').trim().slice(0, 300),
    gear: v.gear ? 1 : 0,
    timed: v.timed ? 1 : 0,
    label: String(v.label ?? '').trim().slice(0, 20) || null,
    enabled: v.enabled === undefined ? 1 : v.enabled ? 1 : 0,
  };
}
