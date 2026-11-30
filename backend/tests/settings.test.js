const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { mock } = require('node:test')
const { setup } = require('./helpers')
const { mockGoogle } = require('./gcalMock')
const User = require('../models/User')

const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    })

// Empty Canvas: no courses. Records every request (url + Authorization header).
function mockCanvasEmpty() {
    const calls = []
    mock.method(globalThis, 'fetch', async (url, opts = {}) => {
        calls.push({ url: String(url), auth: opts.headers?.Authorization })
        return json([])
    })
    return calls
}

describe('settings', () => {
    let h, token, user
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ user, token } = await h.makeUser())
        delete process.env.QUERCUS_TOKEN
        delete process.env.QUERCUS_BASE_URL
    })
    afterEach(() => {
        mock.restoreAll()
        delete process.env.QUERCUS_TOKEN
        delete process.env.QUERCUS_BASE_URL
    })

    const getSettings = () => h.request('GET', '/api/settings', { token })
    const putQuercus = (body) => h.request('PUT', '/api/settings/quercus', { token, body })
    const sync = () => h.request('POST', '/api/quercus/sync', { token })
    // Raw text of a response, to prove a secret never leaks anywhere in the body
    const raw = (res) => JSON.stringify(res.body)

    it('requires auth', async () => {
        assert.equal((await h.request('GET', '/api/settings')).status, 401)
        assert.equal((await h.request('PUT', '/api/settings/quercus', { body: {} })).status, 401)
    })

    it('GET defaults: no token, default baseUrl, google not connected', async () => {
        const res = await getSettings()
        assert.equal(res.status, 200)
        assert.deepEqual(res.body.quercus, {
            baseUrl: 'https://q.utoronto.ca',
            token: null,
            tokenSource: null,
        })
        assert.equal(res.body.google.connected, false)
        assert.equal(res.body.google.email, null)
        assert.equal(res.body.google.calendarId, null)
        assert.equal(typeof res.body.google.configured, 'boolean')
    })

    it('GET with env token → tokenSource env, masked; env baseUrl used', async () => {
        process.env.QUERCUS_TOKEN = 'envsecret1234'
        process.env.QUERCUS_BASE_URL = 'https://canvas.test'
        const res = await getSettings()
        assert.deepEqual(res.body.quercus, {
            baseUrl: 'https://canvas.test',
            token: '••••1234',
            tokenSource: 'env',
        })
        assert.ok(!raw(res).includes('envsecret1234'))
    })

    it('PUT token → GET shows mask + last 4 and tokenSource user; full token never returned', async () => {
        const put = await putQuercus({ token: '  supersecret9876  ' })
        assert.equal(put.status, 200)
        assert.deepEqual(put.body, {
            baseUrl: 'https://q.utoronto.ca',
            token: '••••9876',
            tokenSource: 'user',
        })
        assert.ok(!raw(put).includes('supersecret'))

        const res = await getSettings()
        assert.equal(res.body.quercus.token, '••••9876')
        assert.equal(res.body.quercus.tokenSource, 'user')
        assert.ok(!raw(res).includes('supersecret'))

        // Stored trimmed
        assert.equal((await User.findById(user._id)).quercus.token, 'supersecret9876')
    })

    it('user token wins over env token in the view', async () => {
        process.env.QUERCUS_TOKEN = 'envsecret1234'
        await putQuercus({ token: 'usertoken5555' })
        const res = await getSettings()
        assert.equal(res.body.quercus.token, '••••5555')
        assert.equal(res.body.quercus.tokenSource, 'user')
    })

    it("PUT token '' clears (falls back to env)", async () => {
        process.env.QUERCUS_TOKEN = 'envsecret1234'
        await putQuercus({ token: 'usertoken5555' })
        const put = await putQuercus({ token: '' })
        assert.equal(put.status, 200)
        assert.deepEqual(put.body, {
            baseUrl: 'https://q.utoronto.ca',
            token: '••••1234',
            tokenSource: 'env',
        })
        assert.equal((await User.findById(user._id)).quercus.token, undefined)

        delete process.env.QUERCUS_TOKEN
        await putQuercus({ token: 'usertoken5555' })
        const cleared = await putQuercus({ token: null })
        assert.equal(cleared.body.token, null)
        assert.equal(cleared.body.tokenSource, null)
    })

    it('omitted fields are unchanged', async () => {
        await putQuercus({ token: 'usertoken5555', baseUrl: 'https://canvas.test' })
        const put = await putQuercus({ baseUrl: 'https://other.test' })
        assert.deepEqual(put.body, {
            baseUrl: 'https://other.test',
            token: '••••5555',
            tokenSource: 'user',
        })
        const put2 = await putQuercus({})
        assert.deepEqual(put2.body, put.body)
    })

    it('bad baseUrl → 400 and nothing saved', async () => {
        for (const baseUrl of ['ftp://x', 'nope']) {
            const res = await putQuercus({ token: 'shouldnotsave', baseUrl })
            assert.equal(res.status, 400, baseUrl)
            assert.ok(res.body.error)
        }
        const doc = await User.findById(user._id)
        assert.equal(doc.quercus?.token, undefined)
        assert.equal(doc.quercus?.baseUrl, undefined)
    })

    it('baseUrl trailing slash stripped; empty baseUrl clears to default', async () => {
        const put = await putQuercus({ baseUrl: 'https://canvas.test/' })
        assert.equal(put.body.baseUrl, 'https://canvas.test')
        assert.equal((await User.findById(user._id)).quercus.baseUrl, 'https://canvas.test')

        const cleared = await putQuercus({ baseUrl: '' })
        assert.equal(cleared.body.baseUrl, 'https://q.utoronto.ca')
    })

    it('sync uses the saved token and baseUrl', async () => {
        process.env.QUERCUS_TOKEN = 'envtoken'
        process.env.QUERCUS_BASE_URL = 'https://env.test'
        await putQuercus({ token: 'savedtoken', baseUrl: 'https://saved.test/' })
        const calls = mockCanvasEmpty()
        const res = await sync()
        assert.equal(res.status, 200)
        assert.ok(calls.length > 0)
        for (const c of calls) {
            assert.ok(c.url.startsWith('https://saved.test/'), c.url)
            assert.equal(c.auth, 'Bearer savedtoken')
        }
        assert.ok(!raw(res).includes('savedtoken'))
    })

    it('sync with no user token falls back to env token and baseUrl', async () => {
        process.env.QUERCUS_TOKEN = 'envtoken'
        process.env.QUERCUS_BASE_URL = 'https://env.test'
        const calls = mockCanvasEmpty()
        const res = await sync()
        assert.equal(res.status, 200)
        assert.ok(calls.length > 0)
        for (const c of calls) {
            assert.ok(c.url.startsWith('https://env.test/'), c.url)
            assert.equal(c.auth, 'Bearer envtoken')
        }
    })

    it('sync with neither token → 400 with the new message', async () => {
        const calls = mockCanvasEmpty()
        const res = await sync()
        assert.equal(res.status, 400)
        assert.deepEqual(res.body, {
            error: 'No Quercus token — add one in Settings or set QUERCUS_TOKEN in backend/.env',
        })
        assert.equal(calls.length, 0)
    })

    it('google block reflects the connected user', async () => {
        const g = mockGoogle()
        try {
            const before = await getSettings()
            assert.equal(before.body.google.configured, true)
            assert.equal(before.body.google.connected, false)
            assert.equal(before.body.google.busy.on, false)

            await g.connect(user)
            const res = await getSettings()
            assert.deepEqual(res.body.google, {
                configured: true,
                connected: true,
                email: 'me@gmail.com',
                calendarId: 'cal_julius',
                busy: { on: true, lastReadAt: null, error: null },
            })
            // OAuth tokens never leak through settings
            assert.ok(!raw(res).includes('refreshToken'))
            assert.ok(!raw(res).includes('accessToken'))
        } finally {
            g.restore()
        }
    })
})
