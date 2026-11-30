require('dotenv').config()
const mongoose = require('mongoose')
const app = require('./app')

const PORT = process.env.PORT || 3001
const MONGODB_URI =
    process.env.MONGODB_URI || 'mongodb://localhost:27017/julius'

const start = async () => {
    if (!process.env.JWT_SECRET) {
        console.error('JWT_SECRET is not set — add it to backend/.env')
        process.exit(1)
    }
    await mongoose.connect(MONGODB_URI)
    console.log('Connected to MongoDB')
    app.listen(PORT, () => {
        console.log(`Julius backend listening on http://localhost:${PORT}`)
    })
}

start().catch((err) => {
    console.error('Failed to start server:', err)
    process.exit(1)
})
