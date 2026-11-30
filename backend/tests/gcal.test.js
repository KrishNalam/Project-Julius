const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers')
const { mockGoogle } = require('./gcalMock')
const Task = require('../models/Task')
const Event = require('../models/Event')
const User = require('../models/User')

describe('gcal', () => {
    let h, token, user, g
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
    })
    afterEach(() => g.restore())

    const callsOf = (method) => g.calls.filter((c) => c.method === method)
    const createTask = (body = {}) =>
        h.request('POST', '/api/tasks', {
            token,
            body: { title: 'Essay', dueDate: '2099-03-01', ...body },
        })

    it('POST task with dueDate inserts once on the target calendar', async () => {
        await g.connect(user)
        const res = await createTask()
        assert.equal(res.status, 201)
        const inserts = callsOf('events.insert')
        assert.equal(inserts.length, 1)
        assert.equal(inserts[0].params.calendarId, 'cal_julius')
        const task = await Task.findById(res.body._id)
        assert.match(task.gcalEventId, /^evt_/)
        assert.equal(task.gcalSyncError, null)
    })

    it('PATCH task title patches by eventId, no insert', async () => {
        await g.connect(user)
        const { body: t } = await createTask()
        const eventId = (await Task.findById(t._id)).gcalEventId
        g.calls.length = 0

        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { title: 'Essay v2' },
        })
        assert.equal(res.status, 200)
        const patches = callsOf('events.patch')
        assert.equal(patches.length, 1)
        assert.equal(patches[0].params.eventId, eventId)
        assert.equal(callsOf('events.insert').length, 0)
    })

    it('PATCH failing 404 falls back to insert and stores the new id', async () => {
        await g.connect(user)
        const { body: t } = await createTask()
        const oldId = (await Task.findById(t._id)).gcalEventId
        g.calls.length = 0
        g.failNext('events.patch', 404)

        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { title: 'Essay v2' },
        })
        assert.equal(res.status, 200)
        assert.equal(callsOf('events.insert').length, 1)
        const task = await Task.findById(t._id)
        assert.notEqual(task.gcalEventId, oldId)
        assert.match(task.gcalEventId, /^evt_/)
        assert.equal(task.gcalSyncError, null)
    })

    it('DELETE task deletes its Google event', async () => {
        await g.connect(user)
        const { body: t } = await createTask()
        const eventId = (await Task.findById(t._id)).gcalEventId

        const res = await h.request('DELETE', `/api/tasks/${t._id}`, { token })
        assert.equal(res.status, 200)
        const deletes = callsOf('events.delete')
        assert.equal(deletes.length, 1)
        assert.equal(deletes[0].params.eventId, eventId)
        assert.equal(deletes[0].params.calendarId, 'cal_julius')
    })

    it('insert failing 500 → still 201, error recorded, sync clears it', async () => {
        await g.connect(user)
        g.failNext('events.insert', 500)
        const res = await createTask()
        assert.equal(res.status, 201)
        const failed = await Task.findById(res.body._id)
        assert.ok(failed.gcalSyncError)
        assert.equal(failed.gcalEventId, undefined)

        const sync = await h.request('POST', '/api/google/sync', { token })
        assert.equal(sync.status, 200)
        assert.ok(sync.body.synced >= 1)
        assert.equal(sync.body.failed, 0)
        const fixed = await Task.findById(res.body._id)
        assert.equal(fixed.gcalSyncError, null)
        assert.match(fixed.gcalEventId, /^evt_/)
    })

    it('delete failing 500 → queued in pendingDeletes, retried by sync', async () => {
        await g.connect(user)
        const { body: t } = await createTask()
        const eventId = (await Task.findById(t._id)).gcalEventId
        g.failNext('events.delete', 500)

        const res = await h.request('DELETE', `/api/tasks/${t._id}`, { token })
        assert.equal(res.status, 200)
        assert.equal(await Task.countDocuments({ _id: t._id }), 0)
        const queued = (await User.findById(user._id)).google.pendingDeletes
        assert.equal(queued.length, 1)
        assert.equal(queued[0].calendarId, 'cal_julius')
        assert.equal(queued[0].eventId, eventId)

        g.calls.length = 0
        const sync = await h.request('POST', '/api/google/sync', { token })
        assert.equal(sync.status, 200)
        const deletes = callsOf('events.delete')
        assert.equal(deletes.length, 1)
        assert.equal(deletes[0].params.eventId, eventId)
        assert.equal((await User.findById(user._id)).google.pendingDeletes.length, 0)
    })

    it('pendingDeletes that fail again are kept', async () => {
        await g.connect(user)
        const { body: t } = await createTask()
        g.failNext('events.delete', 500)
        await h.request('DELETE', `/api/tasks/${t._id}`, { token })
        g.failNext('events.delete', 500)

        await h.request('POST', '/api/google/sync', { token })
        assert.equal((await User.findById(user._id)).google.pendingDeletes.length, 1)
    })

    it('PATCH event title/dueDate patches Google; bad dueDate → 400', async () => {
        await g.connect(user)
        const event = await Event.create({
            userId: user._id,
            title: 'Midterm',
            dueDate: '2099-02-01',
            source: 'syllabus.pdf',
            gcalEventId: 'evt_existing',
        })

        const res = await h.request('PATCH', `/api/events/${event._id}`, {
            token,
            body: { title: 'Midterm 1', dueDate: '2099-02-05' },
        })
        assert.equal(res.status, 200)
        assert.equal(res.body.title, 'Midterm 1')
        assert.equal(res.body.dueDate, '2099-02-05')
        const patches = callsOf('events.patch')
        assert.equal(patches.length, 1)
        assert.equal(patches[0].params.eventId, 'evt_existing')
        assert.equal(patches[0].params.requestBody.start.date, '2099-02-05')

        for (const dueDate of ['soon', '2099-13-40', '', 20990205]) {
            const bad = await h.request('PATCH', `/api/events/${event._id}`, {
                token,
                body: { dueDate },
            })
            assert.equal(bad.status, 400)
        }
        const empty = await h.request('PATCH', `/api/events/${event._id}`, {
            token,
            body: { title: '  ' },
        })
        assert.equal(empty.status, 400)
    })

    it('unconnected user → no Google calls', async () => {
        const { body: t } = await createTask()
        await h.request('PATCH', `/api/tasks/${t._id}`, { token, body: { title: 'x' } })
        await h.request('DELETE', `/api/tasks/${t._id}`, { token })
        const sync = await h.request('POST', '/api/google/sync', { token })
        assert.equal(sync.status, 400)
        assert.deepEqual(g.calls, [])
    })
})
