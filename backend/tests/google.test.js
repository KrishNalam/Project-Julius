const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')
const { google } = require('googleapis')
const { setup } = require('./helpers')
const { mockGoogle } = require('./gcalMock')
const Task = require('../models/Task')
const Event = require('../models/Event')
const PrepSlot = require('../models/PrepSlot')
const User = require('../models/User')

describe('google', () => {
    let h, token, user, g, server, base
    before(async () => {
        h = await setup()
        // The callback is a redirect, so it needs a client that doesn't follow it
        server = await new Promise((resolve) => {
            const s = require('../app').listen(0, '127.0.0.1', () => resolve(s))
        })
        base = `http://127.0.0.1:${server.address().port}`
    })
    after(async () => {
        await new Promise((resolve) => server.close(resolve))
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ user, token } = await h.makeUser())
        g = mockGoogle()
    })
    afterEach(() => {
        mock.restoreAll()
        g.restore()
    })

    const callsOf = (method) => g.calls.filter((c) => c.method === method)
    const reload = () => User.findById(user._id)
    const put = (calendarId) =>
        h.request('PUT', '/api/google/calendar', { token, body: { calendarId } })

    // A future task, a future slot and a past task, each with a Google id
    const seed = async () => {
        const task = await Task.create({
            userId: user._id, title: 'Future', dueDate: '2099-01-10', gcalEventId: 'evt_task',
        })
        const slot = await PrepSlot.create({
            userId: user._id, itemId: task._id, itemType: 'task', title: 'Prep: Future',
            date: '2099-01-09', startTime: '09:00', endTime: '10:00', gcalEventId: 'evt_slot',
        })
        const past = await Task.create({
            userId: user._id, title: 'Past', dueDate: '2000-01-10', gcalEventId: 'evt_past',
        })
        return { task, slot, past }
    }

    it('auth-url asks for the account chooser and email scopes', async () => {
        const res = await h.request('GET', '/api/google/auth-url', { token })
        assert.equal(res.status, 200)
        const url = new URL(res.body.url)
        assert.equal(url.searchParams.get('prompt'), 'select_account consent')
        const scope = url.searchParams.get('scope').split(' ')
        assert.ok(scope.includes('openid'))
        assert.ok(scope.includes('email'))
        assert.ok(scope.includes('https://www.googleapis.com/auth/calendar'))
    })

    describe('callback', () => {
        const hit = async (email) => {
            mock.method(google.auth.OAuth2.prototype, 'getToken', async () => ({
                tokens: {
                    access_token: 'at',
                    refresh_token: 'rt',
                    expiry_date: Date.now() + 3600e3,
                    id_token: jwt.sign({ email }, 'x'),
                },
            }))
            const state = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET)
            const res = await fetch(
                `${base}/api/google/callback?code=abc&state=${state}`,
                { redirect: 'manual' }
            )
            return { status: res.status, location: res.headers.get('location') }
        }

        it('stores the account email and redirects connected', async () => {
            const res = await hit('New@Gmail.com')
            assert.equal(res.status, 302)
            assert.match(res.location, /\?google=connected$/)
            const u = await reload()
            assert.equal(u.google.email, 'new@gmail.com')
            assert.equal(u.google.connected, true)
            assert.equal(u.google.accessToken, 'at')
        })

        it('a different account clears the chosen calendar and pending deletes', async () => {
            await g.connect(user)
            const fresh = await reload()
            fresh.google.pendingDeletes.push({ calendarId: 'cal_julius', eventId: 'e1' })
            await fresh.save()
            await hit('other@gmail.com')
            const u = await reload()
            assert.equal(u.google.email, 'other@gmail.com')
            assert.ok(!u.google.calendarId)
            assert.equal(u.google.pendingDeletes.length, 0)
        })

        it('the same account keeps its calendar', async () => {
            await g.connect(user)
            await hit('me@gmail.com')
            assert.equal((await reload()).google.calendarId, 'cal_julius')
        })
    })

    it('disconnect keeps email + calendarId; status reflects it', async () => {
        await g.connect(user)
        const res = await h.request('DELETE', '/api/google/disconnect', { token })
        assert.deepEqual(res.body, { connected: false })
        const u = await reload()
        assert.equal(u.google.connected, false)
        assert.ok(!u.google.accessToken)
        assert.ok(!u.google.refreshToken)
        const status = await h.request('GET', '/api/google/status', { token })
        assert.deepEqual(status.body, {
            configured: true,
            connected: false,
            email: 'me@gmail.com',
            calendarId: 'cal_julius',
        })
    })

    describe('GET calendars', () => {
        it('lists only writable calendars with the selection', async () => {
            await g.connect(user)
            const res = await h.request('GET', '/api/google/calendars', { token })
            assert.equal(res.status, 200)
            assert.deepEqual(res.body, {
                calendars: [
                    { id: 'primary', summary: 'me@gmail.com', primary: true },
                    { id: 'cal_julius', summary: 'Project Julius', primary: false },
                ],
                selected: 'cal_julius',
            })
        })

        it('400 when not connected', async () => {
            const res = await h.request('GET', '/api/google/calendars', { token })
            assert.equal(res.status, 400)
        })

        it('502 when Google fails', async () => {
            await g.connect(user)
            g.failNext('calendarList.list', 500)
            const res = await h.request('GET', '/api/google/calendars', { token })
            assert.equal(res.status, 502)
            assert.ok(res.body.error)
        })
    })

    describe('PUT calendar', () => {
        it('moves only future Julius items, keeps ids, saves the calendar', async () => {
            await g.connect(user)
            const { task, slot, past } = await seed()
            const res = await put('primary')
            assert.equal(res.status, 200)
            assert.deepEqual(res.body, { calendarId: 'primary', moved: 2, failed: 0 })

            const moves = callsOf('events.move')
            assert.equal(moves.length, 2)
            assert.deepEqual(moves.map((m) => m.params.eventId).sort(), ['evt_slot', 'evt_task'])
            for (const m of moves) {
                assert.equal(m.params.calendarId, 'cal_julius')
                assert.equal(m.params.destination, 'primary')
            }
            assert.equal((await Task.findById(task._id)).gcalEventId, 'evt_task')
            assert.equal((await PrepSlot.findById(slot._id)).gcalEventId, 'evt_slot')
            assert.equal((await Task.findById(past._id)).gcalEventId, 'evt_past')
            assert.equal((await reload()).google.calendarId, 'primary')
        })

        it('same calendar is a no-op', async () => {
            await g.connect(user)
            await seed()
            const res = await put('cal_julius')
            assert.deepEqual(res.body, { calendarId: 'cal_julius', moved: 0, failed: 0 })
            assert.equal(callsOf('events.move').length, 0)
        })

        it('a failed move unsets the id, records the error, queues the old copy', async () => {
            await g.connect(user)
            const { task, slot } = await seed()
            g.failNext('events.move', 500)
            const res = await put('primary')
            assert.equal(res.status, 200)
            assert.equal(res.body.failed, 1)
            assert.equal(res.body.moved, 1)

            const docs = [await Task.findById(task._id), await PrepSlot.findById(slot._id)]
            const failedDoc = docs.find((d) => !d.gcalEventId)
            const okDoc = docs.find((d) => d.gcalEventId)
            assert.ok(failedDoc && okDoc)
            assert.ok(failedDoc.gcalSyncError)
            const u = await reload()
            assert.equal(u.google.pendingDeletes.length, 1)
            assert.equal(u.google.pendingDeletes[0].calendarId, 'cal_julius')
            assert.equal(u.google.pendingDeletes[0].eventId, okDoc.gcalEventId === 'evt_task' ? 'evt_slot' : 'evt_task')
            assert.equal(u.google.calendarId, 'primary')
        })

        it('400 for a read-only or unknown calendar', async () => {
            await g.connect(user)
            await seed()
            assert.equal((await put('cal_ro')).status, 400)
            assert.equal((await put('nope')).status, 400)
            assert.equal((await put('')).status, 400)
            assert.equal(callsOf('events.move').length, 0)
            assert.equal((await reload()).google.calendarId, 'cal_julius')
        })

        it("'new' creates Project Julius then moves into it", async () => {
            await g.connect(user)
            await seed()
            const res = await put('new')
            assert.equal(res.status, 200)
            const inserts = callsOf('calendars.insert')
            assert.equal(inserts.length, 1)
            assert.equal(inserts[0].params.requestBody.summary, 'Project Julius')
            assert.match(res.body.calendarId, /^cal_/)
            assert.equal(res.body.moved, 2)
            for (const m of callsOf('events.move')) {
                assert.equal(m.params.destination, res.body.calendarId)
            }
            assert.equal((await reload()).google.calendarId, res.body.calendarId)
        })

        it('400 when not connected', async () => {
            assert.equal((await put('primary')).status, 400)
        })

        it('never touches events Julius did not create', async () => {
            await g.connect(user)
            await seed()
            // a task without a stored id, and an event with one
            await Task.create({ userId: user._id, title: 'No id', dueDate: '2099-02-01' })
            await Event.create({
                userId: user._id, title: 'Ev', dueDate: '2099-02-02', source: 'doc.pdf', gcalEventId: 'evt_ev',
            })
            await put('primary')
            assert.equal(callsOf('events.list').length, 0)
            const ids = callsOf('events.move').map((m) => m.params.eventId).sort()
            assert.deepEqual(ids, ['evt_ev', 'evt_slot', 'evt_task'])
            assert.ok(g.calls.every((c) => !c.method.startsWith('events.') || c.params.eventId))
        })
    })
})
