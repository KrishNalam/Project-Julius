const express = require('express')

const router = express.Router()

// Stub — implemented in T004
router.post('/sync', (req, res) => {
    res.status(501).json({ error: 'Not implemented' })
})

module.exports = router
