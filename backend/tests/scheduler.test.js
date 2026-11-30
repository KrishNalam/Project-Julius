const { describe, it, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers')
const { replan, prepMinutesFor, buildConfig } = require('../services/scheduler')
const Task = require('../models/Task')
const Rule = require('../models/Rule')

const pad = (n) => String(n).padStart(2, '0')
const keyFor = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
// Local-date key `delta` days from today
const dayKey = (delta) => {
    const d = new Date()
    d.setDate(d.getDate() + delta)
    return keyFor(d)
}
const shift = (key, delta) => {
    const [y, m, d] = key.split('-').map(Number)
    return keyFor(new Date(y, m - 1, d + delta))
}
const minutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number)
    return h * 60 + m
}
const totalMinutes = (slots) =>
    slots.reduce((sum, s) => sum + minutes(s.endTime) - minutes(s.startTime), 0)

describe('scheduler', () => {
    let h, user
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ user } = await h.makeUser())
    })

    const makeTask = (fields) =>
        Task.create({ userId: user._id, needsPrep: true, dueDate: dayKey(25), ...fields })

    describe('prepMinutesFor precedence', () => {
        const rules = [{ type: 'keyword-hours', keyword: 'MAT137', hours: 3 }]

        it('keyword rule beats manual prepHours and difficulty', () => {
            const config = buildConfig(rules)
            const item = { title: 'mat137 quiz', prepHours: 6, difficulty: 5 }
            assert.equal(prepMinutesFor(item, config), 180)
        })

        it('manual prepHours beats difficulty', () => {
            const config = buildConfig(rules)
            const item = { title: 'Essay', prepHours: 2.5, difficulty: 5 }
            assert.equal(prepMinutesFor(item, config), 150)
        })

        it('difficulty used when prepHours is null', () => {
            const config = buildConfig([])
            assert.equal(prepMinutesFor({ title: 'x', prepHours: null, difficulty: 5 }, config), 600)
            assert.equal(prepMinutesFor({ title: 'x', prepHours: null, difficulty: 1 }, config), 60)
            assert.equal(prepMinutesFor({ title: 'x', prepHours: null }, config), 240)
        })
    })

    it('difficulty 5, prepHours null → 10h, no slot earlier than due−14', async () => {
        const due = dayKey(25)
        await makeTask({ title: 'Final', dueDate: due, difficulty: 5, prepHours: null })
        const { slots, warnings } = await replan(user._id)
        assert.equal(warnings.length, 0)
        assert.equal(totalMinutes(slots), 600)
        const earliest = shift(due, -14)
        for (const s of slots) {
            assert.ok(s.date >= earliest, `${s.date} is before ${earliest}`)
            assert.ok(s.date < due)
        }
    })

    it('difficulty 1 → 1h within due−2..due−1', async () => {
        const due = dayKey(25)
        await makeTask({ title: 'Quiz', dueDate: due, difficulty: 1, prepHours: null })
        const { slots } = await replan(user._id)
        assert.equal(slots.length, 1)
        assert.equal(totalMinutes(slots), 60)
        assert.ok(slots[0].date >= shift(due, -2) && slots[0].date <= shift(due, -1))
    })

    it('difficulty 3 (4h) spreads across due−1, −3, −5, −7', async () => {
        const due = dayKey(25)
        await makeTask({ title: 'Report', dueDate: due, difficulty: 3, prepHours: null })
        const { slots } = await replan(user._id)
        const dates = slots.map((s) => s.date).sort()
        assert.deepEqual(
            dates,
            [shift(due, -7), shift(due, -5), shift(due, -3), shift(due, -1)]
        )
    })

    describe('falls back to all days when preferred days are unavailable', () => {
        const weekdayOf = (key) => {
            const [y, m, d] = key.split('-').map(Number)
            return new Date(y, m - 1, d).getDay()
        }
        const blockWholeDay = (dateKey) =>
            Rule.create({
                userId: user._id,
                type: 'blocked-time',
                days: [weekdayOf(dateKey)],
                startTime: '00:00',
                endTime: '23:59',
            })

        it('difficulty 1 with due−1 blocked still schedules on due−2', async () => {
            const due = dayKey(25)
            await blockWholeDay(shift(due, -1))
            await makeTask({ title: 'Quiz', dueDate: due, difficulty: 1, prepHours: null })
            const { slots, warnings } = await replan(user._id)
            assert.equal(warnings.length, 0)
            assert.equal(slots.length, 1)
            assert.equal(slots[0].date, shift(due, -2))
            assert.equal(totalMinutes(slots), 60)
        })

        it('difficulty 3 with all preferred days blocked uses the other days', async () => {
            const due = dayKey(25)
            const blocked = [1, 3, 5, 7].map((i) => shift(due, -i))
            for (const key of blocked) await blockWholeDay(key)
            await makeTask({ title: 'Report', dueDate: due, difficulty: 3, prepHours: null })
            const { slots, warnings } = await replan(user._id)
            assert.equal(warnings.length, 0)
            assert.equal(totalMinutes(slots), 240)
            const blockedWeekdays = blocked.map(weekdayOf)
            for (const s of slots) {
                assert.ok(!blockedWeekdays.includes(weekdayOf(s.date)), `${s.date} is blocked`)
            }
        })
    })

    it('daily cap above 10h is not silently limited to 10 passes', async () => {
        const due = dayKey(25)
        await Rule.create({ userId: user._id, type: 'daily-cap', hours: 24 })
        await Rule.create({
            userId: user._id,
            type: 'working-hours',
            startTime: '00:00',
            endTime: '23:59',
        })
        // difficulty 1 → window of 2 days; 15h manual needs > 10 blocks/day-pass
        await makeTask({ title: 'Cram', dueDate: due, difficulty: 1, prepHours: 15 })
        const { slots, warnings } = await replan(user._id)
        assert.equal(warnings.length, 0)
        assert.equal(totalMinutes(slots), 900)
    })

    it('reports overload when a daily-cap rule makes the prep unfittable', async () => {
        const due = dayKey(25)
        await Rule.create({ userId: user._id, type: 'daily-cap', hours: 0.25 })
        const task = await makeTask({
            title: 'Final',
            dueDate: due,
            difficulty: 5,
            prepHours: null,
        })
        const { slots, warnings, overload } = await replan(user._id)
        assert.equal(slots.length, 0)
        assert.deepEqual(warnings, [])
        assert.deepEqual(overload, [
            {
                date: due,
                neededHours: 10,
                availableHours: 0,
                items: [
                    {
                        id: task._id,
                        type: 'task',
                        title: 'Final',
                        dueDate: due,
                        neededHours: 10,
                        placedHours: 0,
                    },
                ],
            },
        ])
    })

    it('places the most constrained item first (not by due date)', async () => {
        await Rule.create({ userId: user._id, type: 'daily-cap', hours: 1 })
        const L = await makeTask({
            title: 'L',
            dueDate: dayKey(4),
            difficulty: 3,
            prepHours: 3,
        })
        const Q = await makeTask({
            title: 'Q',
            dueDate: dayKey(5),
            difficulty: 1,
            prepHours: 2,
        })
        const { slots, overload } = await replan(user._id)
        assert.deepEqual(overload, [])
        const datesOf = (t) =>
            slots
                .filter((s) => String(s.itemId) === String(t._id))
                .map((s) => s.date)
                .sort()
        assert.deepEqual(datesOf(Q), [dayKey(3), dayKey(4)])
        assert.deepEqual(datesOf(L), [dayKey(0), dayKey(1), dayKey(2)])
    })

    describe('window extension', () => {
        const weekdayOf = (key) => {
            const [y, m, d] = key.split('-').map(Number)
            return new Date(y, m - 1, d).getDay()
        }
        const blockDay = (key) =>
            Rule.create({
                userId: user._id,
                type: 'blocked-time',
                days: [weekdayOf(key)],
                startTime: '00:00',
                endTime: '23:59',
            })

        it('difficulty 1 with due−1 and due−2 blocked is placed on due−3', async () => {
            const due = dayKey(10)
            // 7-day blocks would hit due−8 too, which is fine: due−3 is free
            await blockDay(shift(due, -1))
            await blockDay(shift(due, -2))
            await makeTask({ title: 'Quiz', dueDate: due, difficulty: 1, prepHours: null })
            const { slots, overload } = await replan(user._id)
            assert.deepEqual(overload, [])
            assert.equal(slots.length, 1)
            assert.equal(slots[0].date, shift(due, -3))
        })

        it('a task due tomorrow with today fully blocked is overload', async () => {
            const due = dayKey(1)
            await blockDay(dayKey(0))
            const task = await makeTask({
                title: 'Quiz',
                dueDate: due,
                difficulty: 1,
                prepHours: null,
            })
            const { slots, overload } = await replan(user._id)
            assert.equal(slots.length, 0)
            assert.equal(overload.length, 1)
            assert.equal(overload[0].date, due)
            assert.equal(overload[0].neededHours, 1)
            assert.equal(overload[0].availableHours, 0)
            assert.equal(overload[0].items.length, 1)
            assert.equal(String(overload[0].items[0].id), String(task._id))
        })
    })

    it('never extends a window before today', async () => {
        await makeTask({ title: 'Quiz', dueDate: dayKey(3), difficulty: 1, prepHours: 20 })
        const { slots } = await replan(user._id)
        for (const s of slots) assert.ok(s.date >= dayKey(0))
    })

    it('planned-around busy time comes from readBusy, without counting toward the cap', async () => {
        const due = dayKey(2)
        await makeTask({ title: 'Quiz', dueDate: due, difficulty: 1, prepHours: 4 })
        const busyByDate = { [dayKey(1)]: [[9 * 60, 17 * 60]] }
        const { slots } = await replan(user._id, {
            readBusy: async () => ({ busyByDate, error: null }),
        })
        assert.equal(totalMinutes(slots), 240)
        for (const s of slots.filter((x) => x.date === dayKey(1))) {
            assert.ok(minutes(s.startTime) >= 17 * 60)
        }
        const failed = await replan(user._id, {
            readBusy: async () => {
                throw new Error('boom')
            },
        })
        assert.match(failed.warnings[0], /^Couldn't read Google busy times \(boom\)/)
    })
})
