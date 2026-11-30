const mongoose = require('mongoose')

// An auto-scheduled block of prep time for a flagged task/event.
// Regular slots are diffed on every replan; pinned = user moved it (kept as-is),
// skipped = user deleted it (window stays busy, hidden from the API).
const prepSlotSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },
        itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
        itemType: { type: String, enum: ['task', 'event'], required: true },
        title: { type: String, required: true }, // "Prep: <item title>"
        date: { type: String, required: true }, // 'YYYY-MM-DD'
        startTime: { type: String, required: true }, // 'HH:MM'
        endTime: { type: String, required: true }, // 'HH:MM'
        pinned: { type: Boolean, default: false },
        skipped: { type: Boolean, default: false },
        gcalEventId: String,
        gcalSyncError: { type: String, default: null }, // last Google error; null = in sync
    },
    { timestamps: true }
)

module.exports = mongoose.model('PrepSlot', prepSlotSchema)
