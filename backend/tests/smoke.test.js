const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers')

describe('smoke', () => {
    let h
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })

    it('GET /api/health → 200', async () => {
        const res = await h.request('GET', '/api/health')
        assert.equal(res.status, 200)
        assert.deepEqual(res.body, { status: 'ok' })
    })

    it('GET /api/tasks without token → 401', async () => {
        const res = await h.request('GET', '/api/tasks')
        assert.equal(res.status, 401)
    })

    it('GET /api/tasks with token → 200 []', async () => {
        const { token } = await h.makeUser()
        const res = await h.request('GET', '/api/tasks', { token })
        assert.equal(res.status, 200)
        assert.deepEqual(res.body, [])
    })

    it('POST /api/quercus/sync without QUERCUS_TOKEN → 400', async () => {
        delete process.env.QUERCUS_TOKEN
        const { token } = await h.makeUser('q@test.dev')
        const res = await h.request('POST', '/api/quercus/sync', { token })
        assert.equal(res.status, 400)
        assert.deepEqual(res.body, {
            error: 'No Quercus token — add one in Settings or set QUERCUS_TOKEN in backend/.env',
        })
    })
})
