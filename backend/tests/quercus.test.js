const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { mock } = require('node:test')
const { setup } = require('./helpers')
const Task = require('../models/Task')

const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    })

// Two courses; CSC108 applies group weights, MAT137 doesn't.
const COURSES = [
    { id: 1, course_code: 'CSC108', apply_assignment_group_weights: true },
    { id: 2, course_code: 'MAT137', apply_assignment_group_weights: false },
]
const makeGroups = (overrides = {}) => ({
    1: [
        {
            id: 10,
            group_weight: 30,
            assignments: [
                {
                    id: 101,
                    name: 'Assignment 1',
                    due_at: overrides.due101 ?? '2030-03-10T17:00:00Z',
                    points_possible: 10,
                    published: true,
                    html_url: 'https://canvas.test/a/101',
                },
            ],
        },
        {
            id: 11,
            group_weight: 40,
            assignments: [
                {
                    id: 102,
                    name: 'Midterm',
                    due_at: '2030-03-20T17:00:00Z',
                    points_possible: 50,
                    published: true,
                },
            ],
        },
        {
            id: 12,
            group_weight: 2,
            assignments: [
                {
                    id: 103,
                    name: 'Reading check',
                    due_at: null,
                    points_possible: 5,
                    published: true,
                    is_quiz_assignment: true,
                },
            ],
        },
    ],
    2: [
        {
            id: 20,
            group_weight: 0,
            assignments: [
                {
                    id: 201,
                    name: 'Problem set',
                    due_at: '2030-04-01T17:00:00Z',
                    points_possible: 20,
                    published: true,
                },
            ],
        },
    ],
})

function mockCanvas({ groups = makeGroups(), course2Status = 200, coursesStatus = 200 } = {}) {
    mock.method(globalThis, 'fetch', async (url) => {
        const u = String(url)
        if (u.includes('/api/v1/courses?')) {
            return coursesStatus === 200 ? json(COURSES) : json({}, coursesStatus)
        }
        const m = u.match(/\/api\/v1\/courses\/(\d+)\/assignment_groups/)
        if (m) {
            if (m[1] === '2' && course2Status !== 200) return json({}, course2Status)
            return json(groups[m[1]])
        }
        throw new Error('unmocked url ' + u)
    })
}

describe('quercus', () => {
    let h, token, user
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ user, token } = await h.makeUser())
        process.env.QUERCUS_TOKEN = 'canvas-token'
        process.env.QUERCUS_BASE_URL = 'https://canvas.test'
    })
    afterEach(() => {
        mock.restoreAll()
        delete process.env.QUERCUS_TOKEN
        delete process.env.QUERCUS_BASE_URL
    })

    const sync = () => h.request('POST', '/api/quercus/sync', { token })
    const tasks = () => Task.find({ userId: user._id }).sort({ 'quercus.assignmentId': 1 })

    it('first sync creates tasks with derived fields', async () => {
        mockCanvas()
        const res = await sync()
        assert.equal(res.status, 200)
        assert.equal(res.body.courses, 2)
        assert.equal(res.body.created, 4)
        assert.equal(res.body.updated, 0)
        assert.equal(res.body.unchanged, 0)

        const all = await tasks()
        assert.equal(all.length, 4)
        const byId = Object.fromEntries(all.map((t) => [t.quercus.assignmentId, t]))

        const a1 = byId['101']
        assert.equal(a1.source, 'quercus')
        assert.equal(a1.title, 'CSC108: Assignment 1')
        assert.equal(a1.quercus.courseCode, 'CSC108')
        assert.equal(a1.quercus.points, 10)
        assert.equal(a1.quercus.groupWeight, 30)
        assert.equal(a1.quercus.weight, 30) // sole assignment in its group
        assert.equal(a1.difficulty, 5) // weight >= 20
        assert.equal(a1.needsPrep, true)
        assert.match(a1.dueDate, /^\d{4}-\d{2}-\d{2}$/)

        assert.equal(byId['102'].difficulty, 5) // "Midterm"
        // quiz with 2% weight → difficulty 1, no due date → no prep
        assert.equal(byId['103'].difficulty, 1)
        assert.equal(byId['103'].dueDate, '')
        assert.equal(byId['103'].needsPrep, false)
        // course without group weights: weight unknown, not a quiz → 3
        assert.equal(byId['201'].quercus.weight, null)
        assert.equal(byId['201'].difficulty, 3)
        assert.equal(byId['201'].needsPrep, true)
    })

    it('second identical sync is a no-op', async () => {
        mockCanvas()
        await sync()
        const res = await sync()
        assert.equal(res.status, 200)
        assert.equal(res.body.created, 0)
        assert.equal(res.body.updated, 0)
        assert.equal(res.body.unchanged, 4)
        assert.equal((await tasks()).length, 4)
    })

    it('changed due_at updates the task but preserves overrides and completion', async () => {
        mockCanvas()
        await sync()
        const before = await Task.findOne({ userId: user._id, 'quercus.assignmentId': '101' })
        before.difficulty = 2
        before.difficultyOverridden = true
        before.completed = true
        await before.save()

        mock.restoreAll()
        mockCanvas({ groups: makeGroups({ due101: '2030-05-15T17:00:00Z' }) })
        const res = await sync()
        assert.equal(res.status, 200)
        assert.equal(res.body.updated, 1)
        assert.equal(res.body.created, 0)
        assert.equal(res.body.unchanged, 3)

        const after = await Task.findOne({ userId: user._id, 'quercus.assignmentId': '101' })
        assert.notEqual(after.dueDate, before.dueDate)
        assert.match(after.dueDate, /^2030-05-1[45]$/)
        assert.equal(after.difficulty, 2)
        assert.equal(after.difficultyOverridden, true)
        assert.equal(after.completed, true)
        assert.equal((await tasks()).length, 4)
    })

    it('difficulty-1 quiz with a future due date gets prep; no due date does not', async () => {
        const g = makeGroups()
        g[1][2].assignments[0].due_at = '2030-06-01T17:00:00Z'
        mockCanvas({ groups: g })
        await sync()
        const t103 = await Task.findOne({ userId: user._id, 'quercus.assignmentId': '103' })
        assert.equal(t103.difficulty, 1)
        assert.equal(t103.needsPrep, true)
        assert.equal(t103.needsPrepOverridden, false)
    })

    it('backfill: sets prep on unchanged future tasks, respects override/completed/past, idempotent', async () => {
        const groups = makeGroups({ due101: '2020-03-10T17:00:00Z' }) // 101 is past due
        mockCanvas({ groups })
        await sync()
        const get = (id) => Task.findOne({ userId: user._id, 'quercus.assignmentId': id })
        const set = (id, patch) =>
            Task.updateOne({ userId: user._id, 'quercus.assignmentId': id }, patch)
        await set('101', { needsPrep: false }) // past due → stays
        await set('102', { needsPrep: false, needsPrepOverridden: true }) // overridden → stays
        await set('201', { needsPrep: false }) // future, incomplete, not overridden → flipped
        await set('103', { needsPrep: false, completed: true }) // completed → stays

        const first = await sync()
        assert.equal(first.status, 200)
        assert.equal(first.body.created, 0)
        assert.equal(first.body.updated, 0) // Canvas reports 201 unchanged
        assert.equal((await get('201')).needsPrep, true)
        assert.equal((await get('101')).needsPrep, false)
        assert.equal((await get('102')).needsPrep, false)
        assert.equal((await get('103')).needsPrep, false)

        const snap = async () =>
            JSON.stringify((await tasks()).map((t) => [t.needsPrep, t.needsPrepOverridden, t.updatedAt]))
        const before = await snap()
        await sync()
        assert.equal(await snap(), before)
    })

    it('missing QUERCUS_TOKEN → 400 without calling Canvas', async () => {
        mockCanvas()
        delete process.env.QUERCUS_TOKEN
        const res = await sync()
        assert.equal(res.status, 400)
        assert.match(res.body.error, /QUERCUS_TOKEN/)
        assert.equal(globalThis.fetch.mock.callCount(), 0)
    })

    it('Canvas 401 → 401', async () => {
        mockCanvas({ coursesStatus: 401 })
        const res = await sync()
        assert.equal(res.status, 401)
        assert.ok(res.body.error)
        assert.equal((await tasks()).length, 0)
    })

    it('Canvas 500 on a later course → 502 and no tasks written', async () => {
        // Pre-existing task count must be unchanged
        await Task.create({ userId: user._id, title: 'Manual' })
        mockCanvas({ course2Status: 500 })
        const res = await sync()
        assert.equal(res.status, 502)
        assert.ok(res.body.error)
        assert.equal(await Task.countDocuments({ userId: user._id }), 1)
    })

    it('reports skipped courses (403/404) and still syncs the rest', async () => {
        mockCanvas({ course2Status: 403 })
        const res = await sync()
        assert.equal(res.status, 200)
        assert.equal(res.body.created, 3)
        assert.deepEqual(res.body.skipped, [{ courseId: '2', courseCode: 'MAT137', status: 403 }])
        assert.equal(res.body.courses, 2)
    })

    it('does not touch other users or delete tasks missing from Canvas', async () => {
        mockCanvas()
        await sync()
        mock.restoreAll()
        const g = makeGroups()
        g[1] = g[1].slice(0, 1)
        mockCanvas({ groups: g })
        const res = await sync()
        assert.equal(res.status, 200)
        assert.equal(res.body.unchanged, 2) // 101 and 201
        assert.equal((await tasks()).length, 4)
    })
})
