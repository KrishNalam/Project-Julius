const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const { MongoMemoryServer } = require('mongodb-memory-server')

// Captured at module load so tests may mock globalThis.fetch (e.g. for Canvas)
const realFetch = globalThis.fetch

async function setup() {
    process.env.JWT_SECRET ??= 'test-secret'
    const app = require('../app')
    const User = require('../models/User')

    const mongod = await MongoMemoryServer.create()
    await mongoose.connect(mongod.getUri())
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const base = `http://127.0.0.1:${server.address().port}`

    const request = async (method, path, { token, body } = {}) => {
        const headers = {}
        if (token) headers.Authorization = `Bearer ${token}`
        if (body !== undefined) headers['Content-Type'] = 'application/json'
        const res = await realFetch(base + path, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        })
        const text = await res.text()
        let parsed = null
        if (text) {
            try {
                parsed = JSON.parse(text)
            } catch {
                parsed = text
            }
        }
        return { status: res.status, body: parsed }
    }

    const makeUser = async (email = 'u@test.dev') => {
        const user = await User.create({ email, passwordHash: 'x' })
        const token = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET)
        return { user, token }
    }

    const reset = async () => {
        const collections = Object.values(mongoose.connection.collections)
        await Promise.all(collections.map((c) => c.deleteMany({})))
    }

    const teardown = async () => {
        await new Promise((resolve) => server.close(resolve))
        await mongoose.disconnect()
        await mongod.stop()
    }

    return { request, makeUser, reset, teardown }
}

module.exports = { setup }
