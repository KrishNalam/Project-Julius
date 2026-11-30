// Canvas (Quercus) REST client. No env reads, no DB. See .dae/ARCH.md "Canvas (Quercus) contract".

const DEFAULT_BASE_URL = 'https://q.utoronto.ca'
const TOKEN_MESSAGE =
    'Quercus token is invalid or expired — generate a new one in Quercus → Account → Settings'

class QuercusError extends Error {
    constructor(message, status) {
        super(message)
        this.name = 'QuercusError'
        this.status = status
    }
}

function parseNextLink(header) {
    if (!header) return null
    for (const part of header.split(',')) {
        const m = part.match(/<([^>]*)>\s*;(.*)/)
        if (m && /rel\s*=\s*"?([^";]*\s)?next(\s[^";]*)?"?/i.test(m[2])) return m[1]
    }
    return null
}

async function canvasGetAll(path, { baseUrl = DEFAULT_BASE_URL, token } = {}) {
    const base = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
    let url = /^https?:\/\//i.test(path) ? path : base + path
    const out = []
    while (url) {
        let res
        try {
            res = await globalThis.fetch(url, {
                headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            })
        } catch {
            throw new QuercusError('Could not reach Quercus', 502)
        }
        if (res.status === 401) throw new QuercusError(TOKEN_MESSAGE, 401)
        if (!res.ok) {
            throw new QuercusError(`Quercus returned an error (Canvas status ${res.status})`, 502)
        }
        let data
        try {
            data = await res.json()
        } catch {
            throw new QuercusError('Quercus returned an unreadable response', 502)
        }
        if (!Array.isArray(data)) {
            throw new QuercusError('Quercus returned an unexpected response', 502)
        }
        out.push(...data)
        url = parseNextLink(res.headers?.get?.('link'))
    }
    return out
}

function localDate(iso) {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function normalizeCourse(course, groups) {
    const applyWeights = course.apply_assignment_group_weights === true
    const courseId = String(course.id)
    const courseCode = course.course_code || ''
    const items = []
    for (const group of groups) {
        const published = (group.assignments || []).filter((a) => a && a.published !== false)
        const sum = published.reduce((s, a) => s + (num(a.points_possible) ?? 0), 0)
        const groupWeight = applyWeights ? num(group.group_weight) : null
        for (const a of published) {
            const points = num(a.points_possible)
            const types = Array.isArray(a.submission_types) ? a.submission_types : []
            const weight =
                groupWeight !== null && points !== null && sum > 0
                    ? (groupWeight * points) / sum
                    : null
            items.push({
                assignmentId: String(a.id),
                courseId,
                courseCode,
                title: a.name || '',
                dueDate: localDate(a.due_at),
                points,
                isQuiz: !!(a.is_quiz_assignment || a.quiz_id || types.includes('online_quiz')),
                url: a.html_url || '',
                groupWeight: sum > 0 ? groupWeight : null,
                weight,
            })
        }
    }
    return items
}

// Returns Item[]. The array also carries `skipped: [{ courseId, courseCode, status }]` for
// courses that returned 403/404 (not fatal).
async function fetchQuercusItems({ baseUrl = DEFAULT_BASE_URL, token } = {}) {
    const courses = await canvasGetAll('/api/v1/courses?enrollment_state=active&per_page=100', {
        baseUrl,
        token,
    })
    const items = []
    const skipped = []
    for (const course of courses) {
        if (!course || course.id == null) continue
        let groups
        try {
            groups = await canvasGetAll(
                `/api/v1/courses/${course.id}/assignment_groups?include[]=assignments&per_page=100`,
                { baseUrl, token }
            )
        } catch (err) {
            const m = err instanceof QuercusError && /Canvas status (403|404)\)/.exec(err.message)
            if (!m) throw err
            skipped.push({
                courseId: String(course.id),
                courseCode: course.course_code || '',
                status: Number(m[1]),
            })
            continue
        }
        items.push(...normalizeCourse(course, groups))
    }
    items.skipped = skipped
    return items
}

module.exports = { QuercusError, canvasGetAll, fetchQuercusItems }
