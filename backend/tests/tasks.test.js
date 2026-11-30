const { describe, it, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers')

describe('tasks', () => {
    let h, token
    before(async () => {
        h = await setup()
    })
    after(async () => {
        await h.teardown()
    })
    beforeEach(async () => {
        await h.reset()
        ;({ token } = await h.makeUser())
    })

    const create = (body) => h.request('POST', '/api/tasks', { token, body })

    it('create defaults: difficulty 3, prepHours null, not overridden', async () => {
        const res = await create({ title: 'Essay' })
        assert.equal(res.status, 201)
        assert.equal(res.body.difficulty, 3)
        assert.equal(res.body.prepHours, null)
        assert.equal(res.body.difficultyOverridden, false)
        assert.equal(res.body.source, 'manual')
    })

    it('create accepts difficulty and prepHours', async () => {
        const res = await create({ title: 'Exam', difficulty: 5, prepHours: 6 })
        assert.equal(res.status, 201)
        assert.equal(res.body.difficulty, 5)
        assert.equal(res.body.prepHours, 6)
    })

    it('create with invalid difficulty → 400', async () => {
        for (const difficulty of [0, 6, 2.5, '3']) {
            const res = await create({ title: 'x', difficulty })
            assert.equal(res.status, 400)
            assert.ok(res.body.error)
        }
    })

    it('PATCH difficulty sets difficultyOverridden', async () => {
        const { body: t } = await create({ title: 'Essay' })
        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { difficulty: 4 },
        })
        assert.equal(res.status, 200)
        assert.equal(res.body.difficulty, 4)
        assert.equal(res.body.difficultyOverridden, true)
    })

    it('PATCH without difficulty leaves override flag alone', async () => {
        const { body: t } = await create({ title: 'Essay' })
        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { title: 'Essay 2' },
        })
        assert.equal(res.status, 200)
        assert.equal(res.body.difficultyOverridden, false)
    })

    it('PATCH needsPrep (true or false) sets needsPrepOverridden', async () => {
        for (const needsPrep of [true, false]) {
            const { body: t } = await create({ title: 'Essay' })
            assert.equal(t.needsPrepOverridden, false)
            const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
                token,
                body: { needsPrep },
            })
            assert.equal(res.status, 200)
            assert.equal(res.body.needsPrep, needsPrep)
            assert.equal(res.body.needsPrepOverridden, true)
        }
    })

    it('PATCH title only leaves needsPrepOverridden false', async () => {
        const { body: t } = await create({ title: 'Essay' })
        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { title: 'Essay 2' },
        })
        assert.equal(res.status, 200)
        assert.equal(res.body.needsPrepOverridden, false)
    })

    it('PATCH invalid difficulty → 400 and no change', async () => {
        const { body: t } = await create({ title: 'Essay' })
        for (const difficulty of [0, 6, 1.5, 'high', null]) {
            const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
                token,
                body: { difficulty },
            })
            assert.equal(res.status, 400)
            assert.ok(res.body.error)
        }
        const list = await h.request('GET', '/api/tasks', { token })
        assert.equal(list.body[0].difficulty, 3)
        assert.equal(list.body[0].difficultyOverridden, false)
    })

    it('PATCH prepHours null clears to auto', async () => {
        const { body: t } = await create({ title: 'Essay', prepHours: 5 })
        assert.equal(t.prepHours, 5)
        const res = await h.request('PATCH', `/api/tasks/${t._id}`, {
            token,
            body: { prepHours: null },
        })
        assert.equal(res.status, 200)
        assert.equal(res.body.prepHours, null)
    })
})
