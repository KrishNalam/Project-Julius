const express = require('express')
const Task = require('../models/Task')
const User = require('../models/User')
const { QuercusError, fetchQuercusItems } = require('../services/quercus')
const { deriveDifficulty } = require('../services/difficulty')
const { replanAndSync } = require('../services/scheduler')

const router = express.Router()

const nullable = (v) => (v == null ? null : v)

// POST /api/quercus/sync — pull assignments from Canvas and upsert Tasks (never deletes)
router.post('/sync', async (req, res, next) => {
    try {
        // Saved user token wins over env; env is read per request
        const userId = req.userId
        const user = await User.findById(userId)
        const token = user?.quercus?.token || process.env.QUERCUS_TOKEN
        if (!token) {
            return res.status(400).json({
                error: 'No Quercus token — add one in Settings or set QUERCUS_TOKEN in backend/.env',
            })
        }
        const baseUrl =
            user?.quercus?.baseUrl || process.env.QUERCUS_BASE_URL || 'https://q.utoronto.ca'

        // Fetch everything before writing anything, so an upstream failure leaves the DB untouched
        let items
        try {
            items = await fetchQuercusItems({ baseUrl, token })
        } catch (err) {
            if (err instanceof QuercusError) {
                return res.status(err.status).json({ error: err.message })
            }
            throw err
        }
        const skipped = items.skipped || []

        const existing = await Task.find({
            userId,
            'quercus.assignmentId': { $in: items.map((i) => i.assignmentId) },
        })
        const byAssignment = new Map(existing.map((t) => [t.quercus.assignmentId, t]))

        let created = 0
        let updated = 0
        let unchanged = 0

        for (const item of items) {
            const title = `${item.courseCode}: ${item.title}`.trim()
            const quercus = {
                assignmentId: item.assignmentId,
                courseId: item.courseId,
                courseCode: item.courseCode,
                points: nullable(item.points),
                groupWeight: nullable(item.groupWeight),
                weight: nullable(item.weight),
                url: item.url,
            }
            const task = byAssignment.get(item.assignmentId)

            if (!task) {
                const difficulty = deriveDifficulty(item)
                await Task.create({
                    userId,
                    title,
                    dueDate: item.dueDate,
                    source: 'quercus',
                    quercus,
                    difficulty,
                    needsPrep: !!item.dueDate,
                })
                created++
                continue
            }

            const q = task.quercus
            const changed =
                task.title !== title ||
                task.dueDate !== item.dueDate ||
                nullable(q.points) !== quercus.points ||
                nullable(q.weight) !== quercus.weight ||
                nullable(q.groupWeight) !== quercus.groupWeight
            if (!changed) {
                unchanged++
                continue
            }
            task.title = title
            task.dueDate = item.dueDate
            task.quercus = quercus
            if (!task.difficultyOverridden) task.difficulty = deriveDifficulty(item)
            await task.save()
            updated++
        }

        // Backfill (idempotent, runs every sync): prep for every incomplete future Quercus item
        // unless the user explicitly chose needsPrep
        const today = new Date().toLocaleDateString('en-CA')
        await Task.updateMany(
            {
                userId,
                source: 'quercus',
                needsPrep: false,
                needsPrepOverridden: { $ne: true },
                completed: false,
                dueDate: { $gt: today },
            },
            { $set: { needsPrep: true } }
        )

        await replanAndSync(user)

        // Courses seen = distinct courses with fetched items plus those skipped (403/404)
        const courses = new Set([...items.map((i) => i.courseId), ...skipped.map((s) => s.courseId)])
            .size
        res.json({ courses, created, updated, unchanged, skipped })
    } catch (err) {
        next(err)
    }
})

module.exports = router
