const express = require('express')
const jwt = require('jsonwebtoken')
const User = require('../models/User')
const auth = require('../middleware/auth')
const gcal = require('../services/googleCalendar')

const router = express.Router()

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173'
const SCOPES = [
    'https://www.googleapis.com/auth/calendar',
    'openid',
    'email',
]

// GET /api/google/status
router.get('/status', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        res.json({
            configured: gcal.isConfigured(),
            connected: user?.google?.connected ?? false,
            email: user?.google?.email ?? null,
            calendarId: user?.google?.calendarId ?? null,
        })
    } catch (err) {
        next(err)
    }
})

// GET /api/google/auth-url — returns the consent screen URL
router.get('/auth-url', auth, (req, res) => {
    if (!gcal.isConfigured()) {
        return res.status(503).json({
            error: 'Google sync is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env.',
        })
    }

    // The callback arrives as a browser redirect with no auth header,
    // so carry the user id in a short-lived signed state token.
    const state = jwt.sign({ userId: req.userId }, process.env.JWT_SECRET, {
        expiresIn: '10m',
    })

    const url = gcal.createOAuthClient().generateAuthUrl({
        access_type: 'offline',
        prompt: 'select_account consent',
        scope: SCOPES,
        state,
    })
    res.json({ url })
})

// GET /api/google/callback — OAuth redirect target
router.get('/callback', async (req, res) => {
    try {
        const { code, state, error } = req.query
        if (error || !code) {
            return res.redirect(`${FRONTEND_URL}/?google=denied`)
        }

        const { userId } = jwt.verify(state, process.env.JWT_SECRET)
        const user = await User.findById(userId)
        if (!user) return res.redirect(`${FRONTEND_URL}/?google=error`)

        const { tokens } = await gcal.createOAuthClient().getToken(code)
        const email = jwt.decode(tokens.id_token)?.email?.toLowerCase()
        const stored = user.google.email?.toLowerCase()
        if (email && stored && email !== stored) {
            // Different account: its calendar ids mean nothing here
            user.google.calendarId = undefined
            user.google.pendingDeletes = []
        }
        if (email) user.google.email = email
        user.google.connected = true
        user.google.accessToken = tokens.access_token
        if (tokens.refresh_token) user.google.refreshToken = tokens.refresh_token
        user.google.expiryDate = tokens.expiry_date
        await user.save()

        // Push everything they already have, then land back in the app
        await gcal.syncAll(user)
        res.redirect(`${FRONTEND_URL}/?google=connected`)
    } catch (err) {
        console.error('Google OAuth callback failed:', err.message)
        res.redirect(`${FRONTEND_URL}/?google=error`)
    }
})

// POST /api/google/sync — manual full sync
router.post('/sync', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        if (!user?.google?.connected) {
            return res.status(400).json({ error: 'Google Calendar is not connected' })
        }
        res.json(await gcal.syncAll(user))
    } catch (err) {
        next(err)
    }
})

// DELETE /api/google/disconnect
router.delete('/disconnect', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        if (user) {
            // Keep email + calendarId: reconnecting the same account keeps its calendar
            user.google.connected = false
            user.google.accessToken = undefined
            user.google.refreshToken = undefined
            user.google.expiryDate = undefined
            await user.save()
        }
        res.json({ connected: false })
    } catch (err) {
        next(err)
    }
})

// GET /api/google/calendars — calendars Julius may write to
router.get('/calendars', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        if (!gcal.isActive(user)) {
            return res.status(400).json({ error: 'Google Calendar is not connected' })
        }
        let calendars
        try {
            calendars = await gcal.listCalendars(user)
        } catch (err) {
            return res.status(502).json({ error: err.message || 'Google Calendar error' })
        }
        res.json({ calendars, selected: user.google.calendarId ?? null })
    } catch (err) {
        next(err)
    }
})

// PUT /api/google/calendar — choose the calendar ('new' creates "Project Julius")
router.put('/calendar', auth, async (req, res, next) => {
    try {
        const { calendarId } = req.body ?? {}
        if (typeof calendarId !== 'string' || !calendarId.trim()) {
            return res.status(400).json({ error: 'calendarId is required' })
        }
        const user = await User.findById(req.userId)
        if (!gcal.isActive(user)) {
            return res.status(400).json({ error: 'Google Calendar is not connected' })
        }

        let target = calendarId
        try {
            if (calendarId === 'new') {
                const { data } = await gcal
                    .calendarApi(user)
                    .calendars.insert({ requestBody: { summary: gcal.CALENDAR_NAME } })
                target = data.id
            } else {
                const calendars = await gcal.listCalendars(user)
                if (!calendars.some((c) => c.id === calendarId)) {
                    return res.status(400).json({ error: 'Unknown or read-only calendar' })
                }
            }
        } catch (err) {
            return res.status(502).json({ error: err.message || 'Google Calendar error' })
        }

        if (target === user.google.calendarId) {
            return res.json({ calendarId: target, moved: 0, failed: 0 })
        }
        const { moved, failed } = await gcal.moveToCalendar(user, target)
        res.json({ calendarId: target, moved, failed })
    } catch (err) {
        next(err)
    }
})

module.exports = router
