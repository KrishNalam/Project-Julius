const mongoose = require('mongoose')

const userSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
        },
        passwordHash: { type: String, required: true },
        google: {
            connected: { type: Boolean, default: false },
            accessToken: String,
            refreshToken: String,
            expiryDate: Number,
            calendarId: String,
            email: String,
            // Google events whose delete failed; retried on the next syncAll
            pendingDeletes: [
                { calendarId: String, eventId: String, _id: false },
            ],
        },
        quercus: { token: String, baseUrl: String }, // never returned unmasked
    },
    { timestamps: true }
)

module.exports = mongoose.model('User', userSchema)
