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
    }
}

// Timed event body for an auto-scheduled prep slot
const toGcalSlotEvent = (slot) => ({
    summary: slot.title,
    description: 'Auto-scheduled prep time (Project Julius)',
    start: { dateTime: `${slot.date}T${slot.startTime}:00`, timeZone: TIMEZONE },
    end: { dateTime: `${slot.date}T${slot.endTime}:00`, timeZone: TIMEZONE },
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

module.exports = {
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
