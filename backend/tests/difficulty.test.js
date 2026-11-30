const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { deriveDifficulty, prepHoursFor, lookbackDaysFor } = require('../services/difficulty')

describe('difficulty', () => {
    const d = (o) => deriveDifficulty({ title: 'Assignment', isQuiz: false, weight: null, ...o })

    it('weight boundaries', () => {
        assert.equal(d({ weight: 0 }), 1)
        assert.equal(d({ weight: 4.9 }), 1)
        assert.equal(d({ weight: 5 }), 2)
        assert.equal(d({ weight: 9.9 }), 2)
        assert.equal(d({ weight: 10 }), 3)
        assert.equal(d({ weight: 14.9 }), 3)
        assert.equal(d({ weight: 15 }), 4)
        assert.equal(d({ weight: 19.9 }), 4)
        assert.equal(d({ weight: 20 }), 5)
        assert.equal(d({ weight: 50 }), 5)
    })

    it('exam keywords → 5 regardless of weight', () => {
        assert.equal(d({ title: 'Midterm 2', weight: 1 }), 5)
        assert.equal(d({ title: 'Final exam' }), 5)
        assert.equal(d({ title: 'Unit TEST', weight: 2 }), 5)
        assert.equal(d({ title: 'Exam prep', isQuiz: true }), 5)
    })

    it('keywords are whole words', () => {
        assert.equal(d({ title: 'Contest entry', weight: 1 }), 1)
        assert.equal(d({ title: 'Finalize report', weight: 1 }), 1)
    })

    it('quiz with unknown weight → 1', () => {
        assert.equal(d({ title: 'Quiz 3', isQuiz: true }), 1)
        assert.equal(d({ title: 'Quiz 3', isQuiz: true, weight: undefined }), 1)
    })

    it('quiz with known weight uses weight', () => {
        assert.equal(d({ title: 'Quiz 3', isQuiz: true, weight: 12 }), 3)
    })

    it('unknown weight non-quiz → 3', () => {
        assert.equal(d({}), 3)
        assert.equal(d({ weight: undefined }), 3)
    })

    it('prepHoursFor table', () => {
        assert.deepEqual([1, 2, 3, 4, 5].map(prepHoursFor), [1, 2, 4, 6, 10])
    })

    it('lookbackDaysFor table', () => {
        assert.deepEqual([1, 2, 3, 4, 5].map(lookbackDaysFor), [2, 5, 8, 11, 14])
    })
})
