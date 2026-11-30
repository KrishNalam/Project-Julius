const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers')
const { mockGoogle } = require('./gcalMock')
const Task = require('../models/Task')
const PrepSlot = require('../models/PrepSlot')

const pad = (n) => String(n).padStart(2, '0')
const dayKey = (delta) => {
    const d = new Date()
    d.setDate(d.getDate() + delta)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const minutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number)
    return h * 60 + m
}
const toHHMM = (n) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`
const total = (slots) =>
    slots.reduce((sum, s) => sum + minutes(s.endTime) - minutes(s.startTime), 0)

describe('planner', () => {
    let h, user, token, g
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ user, token } = await h.makeUser())
        g = mockGoogle()
        await g.connect(user)
    })
    afterEach(() => g.restore())

    const callsOf = (method) => g.calls.filter((c) => c.method === method)
    const makeTask = (fields) =>
        Task.create({ userId: user._id, needsPrep: true, dueDate: dayKey(20), ...fields })
    const getPlanner = () => h.request('GET', '/api/planner', { token })

    it('concurrent GET /api/planner never duplicates slots', async () => {
        await makeTask({ title: 'Midterm', difficulty: 4 })
        const [a, b] = await Promise.all([getPlanner(), getPlanner()])
        assert.equal(a.status, 200)
        assert.equal(b.status, 200)

        const stored = await PrepSlot.find({ userId: user._id })
        assert.ok(stored.length > 1)
        const keys = stored.map((s) => `${s.date}|${s.startTime}|${s.endTime}`)
        assert.equal(new Set(keys).size, stored.length)
        assert.equal(a.body.slots.length, stored.length)
        assert.equal(b.body.slots.length, stored.length)
        assert.equal(callsOf('events.insert').length, stored.length)
    })

    it('an unchanged plan makes zero events.* Google calls', async () => {
        await makeTask({ title: 'Midterm' })
        const first = await getPlanner()
        assert.ok(first.body.slots.length > 0)
        g.calls.length = 0

        const second = await getPlanner()
        assert.equal(g.calls.filter((c) => c.method.startsWith('events.')).length, 0)
        assert.deepEqual(
            second.body.slots.map((s) => s._id),
            first.body.slots.map((s) => s._id)
        )
    })

    it('10 difficulty-1 tasks due the same day all fit around busy time (AC6)', async () => {
        const due = dayKey(7)
        for (let i = 0; i < 10; i++) {
            await makeTask({ title: `Quiz ${i}`, dueDate: due, difficulty: 1, prepHours: null })
        }
        g.addBusy(dayKey(5), '09:00', '13:00')
        g.addBusy(dayKey(6), '09:00', '13:00')
        g.addBusy(dayKey(6), '14:00', '15:00', 'cal_julius')

        const res = await getPlanner()
        assert.equal(res.status, 200)
        assert.deepEqual(res.body.overload, [])
        assert.deepEqual(res.body.warnings, [])

        const busy = {
            [dayKey(5)]: [[9 * 60, 13 * 60]],
            [dayKey(6)]: [
                [9 * 60, 13 * 60],
                [14 * 60, 15 * 60],
            ],
        }
        const perTask = {}
        for (const s of res.body.slots) {
            perTask[s.itemId] = (perTask[s.itemId] ?? 0) + minutes(s.endTime) - minutes(s.startTime)
            const start = minutes(s.startTime)
            const end = minutes(s.endTime)
            for (const [bs, be] of busy[s.date] ?? []) {
                assert.ok(end <= bs || start >= be, `${s.date} ${s.startTime} overlaps busy`)
            }
            assert.ok(s.date < due)
        }
        assert.equal(Object.keys(perTask).length, 10)
        for (const mins of Object.values(perTask)) assert.ok(mins >= 60)
        // the window had to extend earlier than due−2
        assert.ok(res.body.slots.some((s) => s.date < dayKey(5)))

        const queries = callsOf('freebusy.query')
        assert.equal(queries.length, 1)
        assert.deepEqual(
            queries[0].params.requestBody.items.map((i) => i.id).sort(),
            ['cal_julius', 'primary']
        )
    })

    it('a Google busy-read failure still plans, with one warning', async () => {
        await makeTask({ title: 'Midterm' })
        g.failNext('freebusy.query')
        const res = await getPlanner()
        assert.equal(res.status, 200)
        assert.ok(res.body.slots.length > 0)
        assert.equal(res.body.warnings.length, 1)
        assert.match(res.body.warnings[0], /^Couldn't read Google busy times/)
    })

    it('changing one task only touches that task’s slots', async () => {
        await makeTask({ title: 'Early', dueDate: dayKey(10), difficulty: 3 })
        const late = await makeTask({ title: 'Late', dueDate: dayKey(40), difficulty: 2 })
        const before = (await getPlanner()).body.slots
        const early = before.filter((s) => s.title === 'Prep: Early')
        const lateOld = before.filter((s) => s.title === 'Prep: Late')
        assert.ok(early.length > 0 && lateOld.length > 0)
        const earlyEventIds = (await PrepSlot.find({ _id: { $in: early.map((s) => s._id) } })).map(
            (s) => s.gcalEventId
        )
        const lateEventIds = (await PrepSlot.find({ _id: { $in: lateOld.map((s) => s._id) } })).map(
            (s) => s.gcalEventId
        )
        g.calls.length = 0

        const res = await h.request('PATCH', `/api/tasks/${late._id}`, {
            token,
            body: { difficulty: 5 },
        })
        assert.equal(res.status, 200)

        const after = (await getPlanner()).body.slots
        const earlyAfter = await PrepSlot.find({ _id: { $in: early.map((s) => s._id) } })
        assert.equal(earlyAfter.length, early.length)
        assert.deepEqual(
            earlyAfter.map((s) => s.gcalEventId).sort(),
            [...earlyEventIds].sort()
        )
        assert.equal(after.filter((s) => s.title === 'Prep: Early').length, early.length)

        // Google only saw the late task and its slots
        for (const c of callsOf('events.delete')) {
            assert.ok(lateEventIds.includes(c.params.eventId))
        }
        for (const c of callsOf('events.insert')) {
            assert.notEqual(c.params.requestBody.summary, 'Prep: Early')
        }
        for (const c of callsOf('events.patch')) {
            assert.ok(!earlyEventIds.includes(c.params.eventId))
        }
        assert.ok(callsOf('events.delete').length + callsOf('events.insert').length > 0)
    })

    describe('slot routes', () => {
        let slots, slot, task
        beforeEach(async () => {
            task = await makeTask({ title: 'Final', difficulty: 4 })
            slots = (await getPlanner()).body.slots
            slot = slots[0]
            g.calls.length = 0
        })

        it('PATCH pins the slot, patches Google, and survives a replan', async () => {
            const duration = minutes(slot.endTime) - minutes(slot.startTime)
            const startTime = '19:00'
            const endTime = toHHMM(minutes(startTime) + duration)
            const eventId = (await PrepSlot.findById(slot._id)).gcalEventId

            const res = await h.request('PATCH', `/api/planner/slots/${slot._id}`, {
                token,
                body: { startTime, endTime },
            })
            assert.equal(res.status, 200)
            assert.equal(res.body.pinned, true)
            assert.equal(res.body.startTime, startTime)
            assert.ok(callsOf('events.patch').some((c) => c.params.eventId === eventId))

            const after = (await getPlanner()).body.slots
            const kept = after.find((s) => s._id === slot._id)
            assert.ok(kept)
            assert.equal(kept.date, slot.date)
            assert.equal(kept.startTime, startTime)
            assert.equal(total(after), total(slots))
        })

        it('PATCH validates the body and ownership', async () => {
            for (const body of [
                { startTime: '25:00' },
                { startTime: '12:00', endTime: '11:00' },
                { startTime: '10:00', endTime: '10:00' },
                { date: '2099-13-40' },
            ]) {
                const res = await h.request('PATCH', `/api/planner/slots/${slot._id}`, {
                    token,
                    body,
                })
                assert.equal(res.status, 400, JSON.stringify(body))
            }
            const other = await h.makeUser('other@test.dev')
            const res = await h.request('PATCH', `/api/planner/slots/${slot._id}`, {
                token: other.token,
                body: { startTime: '10:00', endTime: '11:00' },
            })
            assert.equal(res.status, 404)
            const bad = await h.request('PATCH', '/api/planner/slots/nope', {
                token,
                body: { startTime: '10:00' },
            })
            assert.equal(bad.status, 404)
        })

        it('DELETE skips the slot and re-places the block elsewhere', async () => {
            const eventId = (await PrepSlot.findById(slot._id)).gcalEventId

            const res = await h.request('DELETE', `/api/planner/slots/${slot._id}`, { token })
            assert.equal(res.status, 200)
            assert.deepEqual(res.body, { deleted: true })
            assert.ok(callsOf('events.delete').some((c) => c.params.eventId === eventId))

            const after = (await getPlanner()).body.slots
            assert.ok(!after.some((s) => s._id === slot._id))
            assert.equal(total(after), total(slots))
            assert.ok(
                !after.some(
                    (s) =>
                        s.date === slot.date &&
                        s.startTime === slot.startTime &&
                        s.endTime === slot.endTime
                )
            )
            // other users can't skip it, and a skipped slot is gone for its owner too
            const again = await h.request('DELETE', `/api/planner/slots/${slot._id}`, { token })
            assert.equal(again.status, 404)
        })

        it('completing the task removes pinned and skipped slots', async () => {
            await h.request('PATCH', `/api/planner/slots/${slots[0]._id}`, {
                token,
                body: { startTime: '19:00', endTime: '20:00' },
            })
            // the pin's replan may have re-placed the others, so pick from the fresh plan
            const fresh = (await getPlanner()).body.slots.find((s) => !s.pinned)
            await h.request('DELETE', `/api/planner/slots/${fresh._id}`, { token })
            assert.ok((await PrepSlot.countDocuments({ pinned: true })) >= 1)
            assert.ok((await PrepSlot.countDocuments({ skipped: true })) >= 1)

            const res = await h.request('PATCH', `/api/tasks/${task._id}`, {
                token,
                body: { completed: true },
            })
            assert.equal(res.status, 200)
            assert.equal(await PrepSlot.countDocuments({ userId: user._id }), 0)
            assert.deepEqual((await getPlanner()).body.slots, [])
        })
    })
})
