// Pure difficulty math (see ARCH "Difficulty rules")
const EXAM_RE = /\b(exam|midterm|test|final)\b/i

const PREP_HOURS = { 1: 1, 2: 2, 3: 4, 4: 6, 5: 10 }
const LOOKBACK_DAYS = { 1: 2, 2: 5, 3: 8, 4: 11, 5: 14 }

// First match wins. `weight` is the effective % of the course grade (null/undefined = unknown).
const deriveDifficulty = ({ title = '', isQuiz = false, weight = null } = {}) => {
    const known = weight != null && Number.isFinite(weight)
    if (EXAM_RE.test(title || '') || (known && weight >= 20)) return 5
    if (known && weight >= 15) return 4
    if (known && weight >= 10) return 3
    if (known && weight >= 5) return 2
    if (known) return 1
    return isQuiz ? 1 : 3
}

const prepHoursFor = (difficulty) => PREP_HOURS[difficulty] ?? PREP_HOURS[3]
const lookbackDaysFor = (difficulty) => LOOKBACK_DAYS[difficulty] ?? LOOKBACK_DAYS[3]

module.exports = { deriveDifficulty, prepHoursFor, lookbackDaysFor }
