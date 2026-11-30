const express = require('express')
const cors = require('cors')

const auth = require('./middleware/auth')
const authRouter = require('./routes/auth')
const tasksRouter = require('./routes/tasks')
const eventsRouter = require('./routes/events')
const documentsRouter = require('./routes/documents')
const googleRouter = require('./routes/google')
const rulesRouter = require('./routes/rules')
const plannerRouter = require('./routes/planner')
const quercusRouter = require('./routes/quercus')
const settingsRouter = require('./routes/settings')

const app = express()

app.use(cors())
app.use(express.json())

app.get('/api/health', (req, res) => res.json({ status: 'ok' }))
app.use('/api/auth', authRouter)
app.use('/api/google', googleRouter) // /callback must stay public (OAuth redirect)
app.use('/api/tasks', auth, tasksRouter)
app.use('/api/events', auth, eventsRouter)
app.use('/api/documents', auth, documentsRouter)
app.use('/api/rules', auth, rulesRouter)
app.use('/api/planner', auth, plannerRouter)
app.use('/api/quercus', auth, quercusRouter)
app.use('/api/settings', auth, settingsRouter)

// Error handler — surfaces parse/upload failures as JSON
app.use((err, req, res, next) => {
    console.error(err)
    res.status(err.status || 500).json({
        error: err.message || 'Internal server error',
    })
})

module.exports = app
