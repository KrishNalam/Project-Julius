const mongoose = require('mongoose')

const taskSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },
        title: { type: String, required: true, trim: true },
        description: { type: String, default: '' },
        dueDate: { type: String, default: '' }, // 'YYYY-MM-DD', matches frontend
        priority: {
            type: String,
            enum: ['low', 'medium', 'high'],
            default: 'medium',
        },
        completed: { type: Boolean, default: false },
        needsPrep: { type: Boolean, default: false }, // flagged for prep time
        needsPrepOverridden: { type: Boolean, default: false }, // user set needsPrep explicitly; sync never touches it
        prepHours: { type: Number, default: null, min: 0.5, max: 40 }, // null = auto from difficulty
        difficulty: {
            type: Number,
            min: 1,
            max: 5,
            default: 3,
            validate: { validator: Number.isInteger, message: 'difficulty must be an integer' },
        },
        difficultyOverridden: { type: Boolean, default: false },
        source: { type: String, enum: ['manual', 'quercus'], default: 'manual' },
        quercus: {
            assignmentId: String,
            courseId: String,
            courseCode: String,
            points: Number,
            groupWeight: Number,
            weight: Number,
            url: String,
        },
        gcalEventId: String, // set once synced to Google Calendar
        gcalSyncError: { type: String, default: null }, // last Google error; null = in sync
    },
    { timestamps: true }
)

taskSchema.index(
    { userId: 1, 'quercus.assignmentId': 1 },
    { unique: true, partialFilterExpression: { 'quercus.assignmentId': { $type: 'string' } } }
)

module.exports = mongoose.model('Task', taskSchema)
