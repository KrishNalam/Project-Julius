const { google } = require('googleapis')
const Task = require('../models/Task')
const Event = require('../models/Event')
const PrepSlot = require('../models/PrepSlot')

const CALENDAR_NAME = 'Project Julius'
const TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

const isConfigured = () =>
    Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)

const createOAuthClient = () =>
    new google.auth.OAuth2(
        process.env.GOOGLE_CLIENT_ID,
        process.env.GOOGLE_CLIENT_SECRET,
        process.env.GOOGLE_REDIRECT_URI ||
            'http://localhost:3001/api/google/callback'
    )

// OAuth client bound to a user's stored tokens; persists refreshed tokens
const clientForUser = (user) => {
    const client = createOAuthClient()
    client.setCredentials({
        access_token: user.google.accessToken,
        refresh_token: user.google.refreshToken,
        expiry_date: user.google.expiryDate,
    })
    client.on('tokens', async (tokens) => {
        if (tokens.access_token) user.google.accessToken = tokens.access_token
        if (tokens.refresh_token) user.google.refreshToken = tokens.refresh_token
        if (tokens.expiry_date) user.google.expiryDate = tokens.expiry_date
        await user.save().catch(() => {})
    })
    return client
}

const calendarApi = (user) =>
    google.calendar({ version: 'v3', auth: clientForUser(user) })

const isActive = (user) => Boolean(user?.google?.connected) && isConfigured()

// gaxios errors carry the HTTP status in a few places
const errStatus = (err) => err?.response?.status ?? err?.status ?? err?.code

const isGone = (err) => [404, 410].includes(Number(errStatus(err)))

// Calendar every Julius event lives in: the user's chosen one, else find or
// create the dedicated "Project Julius" calendar and remember its id
const targetCalendarId = async (user) => {
    if (user.google.calendarId) return user.google.calendarId

    const api = calendarApi(user)
    const { data: list } = await api.calendarList.list()
    const existing = list.items?.find((c) => c.summary === CALENDAR_NAME)

    const calendarId =
        existing?.id ??
        (await api.calendars.insert({ requestBody: { summary: CALENDAR_NAME } }))
            .data.id

    user.google.calendarId = calendarId
    await user.save()
    return calendarId
}

// Next day as 'YYYY-MM-DD' — all-day events end on the following date
const nextDay = (dateKey) => {
    const [y, m, d] = dateKey.split('-').map(Number)
    const date = new Date(y, m - 1, d + 1)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate()
    ).padStart(2, '0')}`
}

const toGcalEvent = (item, kind) => {
    const isTask = kind === 'task'
    return {
        summary: `${isTask && item.completed ? '✅ ' : ''}${item.title}`,
        description: isTask
            ? item.description || ''
            : `${item.context}\n\nImported from: ${item.source}`,
        start: { date: item.dueDate },
        end: { date: nextDay(item.dueDate) },
        transparency: 'transparent', // never counts as busy in freebusy
    }
}

// Timed event body for an auto-scheduled prep slot
const toGcalSlotEvent = (slot) => ({
    summary: slot.title,
    description: 'Auto-scheduled prep time (Project Julius)',
    start: { dateTime: `${slot.date}T${slot.startTime}:00`, timeZone: TIMEZONE },
    end: { dateTime: `${slot.date}T${slot.endTime}:00`, timeZone: TIMEZONE },
    transparency: 'transparent', // never counts as busy in freebusy
})

// Insert or update one item on Google Calendar. Records the outcome on the
// item (gcalEventId / gcalSyncError). Returns true if Google now has it.
// Never throws: a Google failure must not break the CRUD request.
const pushItem = async (user, doc, kind) => {
    if (!isActive(user)) return false
    if (kind !== 'slot' && !doc.dueDate) return false

    try {
        const requestBody =
            kind === 'slot' ? toGcalSlotEvent(doc) : toGcalEvent(doc, kind)
        const api = calendarApi(user)
        const calendarId = await targetCalendarId(user)

        let eventId = doc.gcalEventId
        let patched = false
        if (eventId) {
            try {
                await api.events.patch({ calendarId, eventId, requestBody })
                patched = true
            } catch (err) {
                // Event was deleted on Google's side — recreate below
                if (!isGone(err)) throw err
            }
        }
        if (!patched) {
            const { data } = await api.events.insert({ calendarId, requestBody })
            eventId = data.id
        }

        doc.gcalEventId = eventId
        doc.gcalSyncError = null
        await doc.save()
        return true
    } catch (err) {
        console.error('Google Calendar push failed:', err.message)
        try {
            doc.gcalSyncError = err.message || 'Google Calendar error'
            await doc.save()
        } catch (saveErr) {
            console.error('Could not record sync error:', saveErr.message)
        }
        return false
    }
}

// Delete one event from Google. Failures are queued on the user and retried
// by syncAll. Never throws.
const removeItem = async (user, gcalEventId) => {
    if (!gcalEventId || !isActive(user) || !user.google.calendarId) return
    const calendarId = user.google.calendarId
    try {
        await calendarApi(user).events.delete({ calendarId, eventId: gcalEventId })
    } catch (err) {
        if (isGone(err)) return // already gone
        console.error('Google Calendar delete failed:', err.message)
        try {
            user.google.pendingDeletes.push({ calendarId, eventId: gcalEventId })
            await user.save()
        } catch (saveErr) {
            console.error('Could not queue delete:', saveErr.message)
        }
    }
}

// Retry queued deletes, keeping the ones that fail again
const retryPendingDeletes = async (user) => {
    const pending = [...(user.google.pendingDeletes ?? [])]
    if (pending.length === 0) return
    const api = calendarApi(user)
    const remaining = []
    for (const { calendarId, eventId } of pending) {
        try {
            await api.events.delete({ calendarId, eventId })
        } catch (err) {
            if (!isGone(err)) remaining.push({ calendarId, eventId })
        }
    }
    user.google.pendingDeletes = remaining
    await user.save()
}

// Push every dated task, document event, and prep slot for this user
const syncAll = async (user) => {
    if (!isActive(user)) return { synced: 0, failed: 0 }

    try {
        await retryPendingDeletes(user)
    } catch (err) {
        console.error('Google Calendar delete retry failed:', err.message)
    }

    const [tasks, events, slots] = await Promise.all([
        Task.find({ userId: user._id, dueDate: { $ne: '' } }),
        Event.find({ userId: user._id }),
        PrepSlot.find({ userId: user._id }),
    ])

    const jobs = [
        ...tasks.map((t) => [t, 'task']),
        ...events.map((e) => [e, 'event']),
        ...slots.filter((s) => s.skipped !== true).map((s) => [s, 'slot']),
    ]

    let synced = 0
    let failed = 0
    for (const [doc, kind] of jobs) {
        if (await pushItem(user, doc, kind)) synced++
        else failed++
    }
    return { synced, failed }
}

// 'YYYY-MM-DD' for today, local time (same convention as task due dates)
const todayKey = () => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
    ).padStart(2, '0')}`
}

// Calendars Julius may write to (writer/owner access only)
const listCalendars = async (user) => {
    const { data } = await calendarApi(user).calendarList.list({
        minAccessRole: 'writer',
    })
    return (data.items ?? []).map((c) => ({
        id: c.id,
        summary: c.summary,
        primary: Boolean(c.primary),
    }))
}

// Switch the target calendar. Future Julius-owned events (only ids we stored)
// are moved with events.move so their ids stay the same; past ones stay put.
// A failed move queues the old copy for deletion and clears the item's id so
// the next sync recreates it in the new calendar.
const moveToCalendar = async (user, newId) => {
    const old = user.google.calendarId
    let moved = 0
    let failed = 0

    if (old && old !== newId) {
        const today = todayKey()
        const [tasks, events, slots] = await Promise.all([
            Task.find({ userId: user._id, dueDate: { $gte: today }, gcalEventId: { $nin: [null, ''] } }),
            Event.find({ userId: user._id, dueDate: { $gte: today }, gcalEventId: { $nin: [null, ''] } }),
            PrepSlot.find({ userId: user._id, date: { $gte: today }, gcalEventId: { $nin: [null, ''] } }),
        ])
        const docs = [...tasks, ...events, ...slots.filter((s) => s.skipped !== true)]
        const api = calendarApi(user)

        for (const doc of docs) {
            const eventId = doc.gcalEventId
            try {
                await api.events.move({ calendarId: old, eventId, destination: newId })
                moved++
            } catch (err) {
                failed++
                console.error('Google Calendar move failed:', err.message)
                user.google.pendingDeletes.push({ calendarId: old, eventId })
                doc.gcalEventId = undefined
                doc.gcalSyncError = err.message || 'Google Calendar error'
                try {
                    await doc.save()
                } catch (saveErr) {
                    console.error('Could not record move failure:', saveErr.message)
                }
            }
        }
    }

    user.google.calendarId = newId
    await user.save()
    return { moved, failed }
}

const dateKeyOf = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
    ).padStart(2, '0')}`

const localMidnight = (dateKey) => {
    const [y, m, d] = dateKey.split('-').map(Number)
    return new Date(y, m - 1, d)
}

// ponytail: in-memory per process; resets on restart until the next planner read
const lastBusyRead = new Map() // String(user._id) → { at: Date, error: string|null }

// Split an ISO busy block at local midnights into [dateKey, startMin, endMin]
const splitBusy = (startIso, endIso) => {
    const pieces = []
    const end = new Date(endIso)
    let cursor = new Date(startIso)
    while (cursor < end) {
        const dayStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate())
        const nextMidnight = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1)
        const pieceEnd = end < nextMidnight ? end : nextMidnight
        const startMin = cursor.getHours() * 60 + cursor.getMinutes()
        const endMin =
            pieceEnd === nextMidnight ? 1440 : pieceEnd.getHours() * 60 + pieceEnd.getMinutes()
        if (endMin > startMin) pieces.push([dateKeyOf(dayStart), startMin, endMin])
        cursor = nextMidnight
    }
    return pieces
}

// The user's busy times on primary + the target calendar, as minutes-of-day per
// local date. null if Google isn't active. Never throws: a Google failure comes
// back as `error` so the planner can warn and carry on.
// ponytail: all-day busy blocks (exactly [0, 1440]) are dropped, so vacations
// and Julius's own legacy all-day entries are ignored.
const readBusy = async (user, fromKey, toKey) => {
    if (!isActive(user)) return null

    const busyByDate = {}
    let error = null
    try {
        const ids = [...new Set(['primary', user.google.calendarId].filter(Boolean))]
        const { data } = await calendarApi(user).freebusy.query({
            requestBody: {
                timeMin: localMidnight(fromKey).toISOString(),
                timeMax: localMidnight(nextDay(toKey)).toISOString(),
                timeZone: TIMEZONE,
                items: ids.map((id) => ({ id })),
            },
        })
        const parts = []
        for (const [id, cal] of Object.entries(data?.calendars ?? {})) {
            if (cal.errors?.length) {
                parts.push(`${id}: ${cal.errors[0].reason}`)
            }
            for (const { start, end } of cal.busy ?? []) {
                for (const [dateKey, s, e] of splitBusy(start, end)) {
                    if (s === 0 && e === 1440) continue
                    ;(busyByDate[dateKey] ??= []).push([s, e])
                }
            }
        }
        error = parts.length ? parts.join('; ') : null
    } catch (err) {
        console.error('Google Calendar busy read failed:', err.message)
        error = err.message || 'Google Calendar error'
        for (const k of Object.keys(busyByDate)) delete busyByDate[k]
    }

    lastBusyRead.set(String(user._id), { at: new Date(), error })
    return { busyByDate, error }
}

const busyStatus = (user) => {
    const last = lastBusyRead.get(String(user?._id))
    return {
        on: isActive(user),
        lastReadAt: last ? last.at.toISOString() : null,
        error: last ? last.error : null,
    }
}

module.exports = {
    readBusy,
    busyStatus,
    isConfigured,
    createOAuthClient,
    calendarApi,
    isActive,
    targetCalendarId,
    pushItem,
    removeItem,
    syncAll,
    listCalendars,
    moveToCalendar,
    CALENDAR_NAME,
}
