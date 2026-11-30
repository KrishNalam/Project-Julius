const express = require('express')
const User = require('../models/User')
const PrepSlot = require('../models/PrepSlot')
const gcal = require('../services/googleCalendar')
const { replanAndSync, withUserLock } = require('../services/scheduler')

const router = express.Router()

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const isValidDate = (s) => {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
    const [y, m, d] = s.split('-').map(Number)
    const date = new Date(y, m - 1, d)
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
}

// The user's visible (not skipped) slot, or null (also for malformed ids)
const findSlot = async (id, userId) => {
    try {
        return await PrepSlot.findOne({ _id: id, userId, skipped: { $ne: true } })
    } catch {
        return null
    }
}

// GET /api/planner — current prep schedule (replans if anything changed;
// a cheap no-op when nothing has)
router.get('/', async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        const { slots, warnings, overload } = await replanAndSync(user)
        res.json({ slots, warnings, overload })
    } catch (err) {
        next(err)
    }
})

// PATCH /api/planner/slots/:id — move a slot; it becomes pinned
router.patch('/slots/:id', async (req, res, next) => {
    try {
        const body = req.body ?? {}
        const { date, startTime, endTime } = body
        if (date !== undefined && !isValidDate(date)) {
            return res.status(400).json({ error: 'date must be YYYY-MM-DD' })
        }
        for (const t of [startTime, endTime]) {
            if (t !== undefined && !(typeof t === 'string' && TIME_RE.test(t))) {
                return res.status(400).json({ error: 'times must be HH:MM' })
            }
        }

        const user = await User.findById(req.userId)
        // Hold the lock for the mutation so a running replan can't delete the
        // slot between our read and save
        const result = await withUserLock(req.userId, async () => {
            const slot = await findSlot(req.params.id, req.userId)
            if (!slot) return { status: 404, body: { error: 'Slot not found' } }

            const start = startTime ?? slot.startTime
            const end = endTime ?? slot.endTime
            if (start >= end) {
                return { status: 400, body: { error: 'startTime must be before endTime' } }
            }
            slot.date = date ?? slot.date
            slot.startTime = start
            slot.endTime = end
            slot.pinned = true
            await slot.save()
            await gcal.pushItem(user, slot, 'slot')
            return { status: 200, body: slot }
        })
        if (result.status !== 200) return res.status(result.status).json(result.body)

        await replanAndSync(user)
        res.json(result.body)
    } catch (err) {
        next(err)
    }
})

// DELETE /api/planner/slots/:id — skip a slot; the replan places the block elsewhere
router.delete('/slots/:id', async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        const found = await withUserLock(req.userId, async () => {
            const slot = await findSlot(req.params.id, req.userId)
            if (!slot) return false
            slot.skipped = true
            slot.pinned = false
            await gcal.removeItem(user, slot.gcalEventId)
            slot.gcalEventId = undefined
            slot.gcalSyncError = null
            await slot.save()
            return true
        })
        if (!found) return res.status(404).json({ error: 'Slot not found' })

        await replanAndSync(user)
        res.json({ deleted: true })
    } catch (err) {
        next(err)
    }
})

module.exports = router
