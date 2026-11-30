const { mock } = require('node:test')
const { google } = require('googleapis')

const DEFAULT_CALENDARS = () => [
    { id: 'primary', summary: 'me@gmail.com', accessRole: 'owner', primary: true },
    { id: 'cal_julius', summary: 'Project Julius', accessRole: 'owner' },
    { id: 'cal_ro', summary: 'Holidays', accessRole: 'reader' },
]

// Stub googleapis' calendar client. Records every call and lets tests fail the
// next call of any method.
//   const g = mockGoogle(); ...; g.restore()
function mockGoogle() {
    const saved = {
        id: process.env.GOOGLE_CLIENT_ID,
        secret: process.env.GOOGLE_CLIENT_SECRET,
    }
    process.env.GOOGLE_CLIENT_ID = 'test-client-id'
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'

    const g = {
        calls: [],
        calendars: DEFAULT_CALENDARS(),
        busy: {}, // calendarId → [{ start: ISO, end: ISO }] backing freebusy.query
        busyErrors: {}, // calendarId → [{ domain, reason }]
    }
    const failures = {} // method → [status, …]
    let counter = 0

    g.failNext = (method, status = 500) => {
        ;(failures[method] ??= []).push(status)
    }

    // Wrap a handler: record, maybe reject, else run
    const call = (method, handler) => async (params = {}) => {
        g.calls.push({ method, params })
        const status = failures[method]?.shift()
        if (status !== undefined) {
            const err = new Error(`${method} failed (${status})`)
            err.response = { status }
            throw err
        }
        return handler(params)
    }

    // Add a local-time busy block ('YYYY-MM-DD', 'HH:MM', 'HH:MM') to a calendar
    g.addBusy = (dateKey, start, end, calendarId = 'primary') => {
        ;(g.busy[calendarId] ??= []).push({
            start: new Date(`${dateKey}T${start}:00`).toISOString(),
            end: new Date(`${dateKey}T${end}:00`).toISOString(),
        })
    }

    g.api = {
        freebusy: {
            query: call('freebusy.query', ({ requestBody } = {}) => ({
                data: {
                    calendars: Object.fromEntries(
                        (requestBody?.items ?? []).map(({ id }) => [
                            id,
                            {
                                busy: g.busy[id] ?? [],
                                ...(g.busyErrors[id] ? { errors: g.busyErrors[id] } : {}),
                            },
                        ])
                    ),
                },
            })),
        },
        events: {
            insert: call('events.insert', () => ({ data: { id: `evt_${++counter}` } })),
            patch: call('events.patch', ({ eventId }) => ({ data: { id: eventId } })),
            delete: call('events.delete', () => ({ data: {} })),
            move: call('events.move', ({ eventId }) => ({ data: { id: eventId } })),
        },
        calendarList: {
            list: call('calendarList.list', ({ minAccessRole } = {}) => ({
                data: {
                    items:
                        minAccessRole === 'writer'
                            ? g.calendars.filter((c) =>
                                  ['owner', 'writer'].includes(c.accessRole)
                              )
                            : g.calendars,
                },
            })),
        },
        calendars: {
            get: call('calendars.get', ({ calendarId }) => {
                const found = g.calendars.find((c) => c.id === calendarId)
                if (!found) {
                    const err = new Error('Not Found')
                    err.response = { status: 404 }
                    throw err
                }
                return { data: found }
            }),
            insert: call('calendars.insert', ({ requestBody }) => ({
                data: { id: `cal_${++counter}`, summary: requestBody?.summary },
            })),
        },
    }

    const stub = mock.method(google, 'calendar', () => g.api)

    g.connect = async (user) => {
        user.google = {
            connected: true,
            accessToken: 'a',
            refreshToken: 'r',
            expiryDate: Date.now() + 60 * 60 * 1000,
            calendarId: 'cal_julius',
            email: 'me@gmail.com',
        }
        await user.save()
    }

    g.restore = () => {
        stub.mock.restore()
        for (const [key, value] of [
            ['GOOGLE_CLIENT_ID', saved.id],
            ['GOOGLE_CLIENT_SECRET', saved.secret],
        ]) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    }

    return g
}

module.exports = { mockGoogle }
