const express = require('express')
const User = require('../models/User')
const gcal = require('../services/googleCalendar')

const router = express.Router()

const DEFAULT_BASE_URL = 'https://q.utoronto.ca'

const mask = (token) => '••••' + token.slice(-4)

// Shape returned by GET /api/settings `.quercus` and PUT /api/settings/quercus.
// Never includes the full token.
function quercusView(user) {
    const saved = user?.quercus?.token || null
    const envToken = process.env.QUERCUS_TOKEN || null
    const token = saved || envToken
    return {
        baseUrl: user?.quercus?.baseUrl || process.env.QUERCUS_BASE_URL || DEFAULT_BASE_URL,
        token: token ? mask(token) : null,
        tokenSource: saved ? 'user' : envToken ? 'env' : null,
    }
}

// GET /api/settings
router.get('/', async (req, res, next) => {
    try {
        const user = await User.findById(req.userId)
        res.json({
            quercus: quercusView(user),
            google: {
                configured: gcal.isConfigured(),
                connected: user?.google?.connected ?? false,
                email: user?.google?.email ?? null,
                calendarId: user?.google?.calendarId ?? null,
                busy: gcal.busyStatus(user),
            },
        })
    } catch (err) {
        next(err)
    }
})

// PUT /api/settings/quercus — body { token?, baseUrl? }; omitted = unchanged, ''/null = clear
router.put('/quercus', async (req, res, next) => {
    try {
        const body = req.body || {}
        const update = {}
        const unset = {}

        if (body.token !== undefined) {
            if (body.token !== null && typeof body.token !== 'string') {
                return res.status(400).json({ error: 'token must be a string' })
            }
            const token = (body.token ?? '').trim()
            if (token) update['quercus.token'] = token
            else unset['quercus.token'] = ''
        }

        if (body.baseUrl !== undefined) {
            if (body.baseUrl !== null && typeof body.baseUrl !== 'string') {
                return res.status(400).json({ error: 'baseUrl must be a string' })
            }
            const raw = (body.baseUrl ?? '').trim()
            if (raw) {
                let url
                try {
                    url = new URL(raw)
                } catch {
                    return res.status(400).json({ error: 'baseUrl must be a valid http(s) URL' })
                }
                if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                    return res.status(400).json({ error: 'baseUrl must be a valid http(s) URL' })
                }
                update['quercus.baseUrl'] = raw.replace(/\/+$/, '')
            } else {
                unset['quercus.baseUrl'] = ''
            }
        }

        const ops = {}
        if (Object.keys(update).length) ops.$set = update
        if (Object.keys(unset).length) ops.$unset = unset
        const user = Object.keys(ops).length
            ? await User.findByIdAndUpdate(req.userId, ops, { new: true })
            : await User.findById(req.userId)

        res.json(quercusView(user))
    } catch (err) {
        next(err)
    }
})

module.exports = router
