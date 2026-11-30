const Task = require('../models/Task')
const Event = require('../models/Event')
const Rule = require('../models/Rule')
const PrepSlot = require('../models/PrepSlot')
const gcal = require('./googleCalendar')
const { prepHoursFor, lookbackDaysFor } = require('./difficulty')

// Defaults, overridable via working-hours / daily-cap rules
const DEFAULT_WORK_START = 9 * 60 // 09:00
const DEFAULT_WORK_END = 21 * 60 // 21:00
const DEFAULT_DAILY_CAP = 4 * 60 // minutes of prep per day
const BLOCK_MINUTES = 60 // one prep block
const EVENT_LOOKBACK_DAYS = 14 // events: how far before the due date we'll schedule

const toMinutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number)
    return h * 60 + m
}

const toHHMM = (minutes) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(
        minutes % 60
    ).padStart(2, '0')}`

const toDateKey = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate()
    ).padStart(2, '0')}`

const parseDateKey = (key) => {
    const [y, m, d] = key.split('-').map(Number)
    return new Date(y, m - 1, d)
}

const addDays = (key, delta) => {
    const date = parseDateKey(key)
    date.setDate(date.getDate() + delta)
    return toDateKey(date)
}

// Turn the user's rules into a scheduler config
const buildConfig = (rules) => {
    const config = {
        workStart: DEFAULT_WORK_START,
        workEnd: DEFAULT_WORK_END,
        dailyCap: DEFAULT_DAILY_CAP,
        blocked: [], // { days: [0-6], start, end } in minutes
        keywordHours: [], // { keyword (lowercase), minutes }
    }

    for (const rule of rules) {
        switch (rule.type) {
            case 'working-hours':
                config.workStart = toMinutes(rule.startTime)
                config.workEnd = toMinutes(rule.endTime)
                break
            case 'daily-cap':
                config.dailyCap = Math.round(rule.hours * 60)
                break
            case 'blocked-time':
                config.blocked.push({
                    days: rule.days ?? [],
                    start: toMinutes(rule.startTime),
                    end: toMinutes(rule.endTime),
                })
                break
            case 'keyword-hours':
                config.keywordHours.push({
                    keyword: rule.keyword.toLowerCase(),
                    minutes: Math.round(rule.hours * 60),
                })
                break
        }
    }
    return config
}

// Minutes of prep an item needs: keyword rule > manual prepHours > difficulty
const prepMinutesFor = (item, config) => {
    const title = item.title.toLowerCase()
    const match = config.keywordHours.find((k) => title.includes(k.keyword))
    if (match) return match.minutes
    if (item.prepHours != null) return Math.round(item.prepHours * 60)
    return Math.round(prepHoursFor(item.difficulty ?? 3) * 60)
}

// Free intervals within working hours on one day, given blocked rules and
// already-placed slots. Intervals are [start, end) minute pairs.
const freeIntervals = (dateKey, config, occupiedByDate) => {
    const weekday = parseDateKey(dateKey).getDay()
    const busy = [
        ...config.blocked
            .filter((b) => b.days.includes(weekday))
            .map((b) => [b.start, b.end]),
        ...(occupiedByDate[dateKey] ?? []),
    ].sort((a, b) => a[0] - b[0])

    const free = []
    let cursor = config.workStart
    for (const [start, end] of busy) {
        if (start > cursor) free.push([cursor, Math.min(start, config.workEnd)])
        cursor = Math.max(cursor, end)
        if (cursor >= config.workEnd) break
    }
    if (cursor < config.workEnd) free.push([cursor, config.workEnd])
    return free.filter(([s, e]) => e - s >= 30)
}

// Try to place one block of `minutes` on `dateKey`. Returns the slot or null.
const placeBlock = (dateKey, minutes, config, occupiedByDate, usedByDate) => {
    const used = usedByDate[dateKey] ?? 0
    const budget = Math.min(minutes, config.dailyCap - used)
    if (budget < 30) return null

    for (const [start, end] of freeIntervals(dateKey, config, occupiedByDate)) {
        const length = Math.min(budget, end - start)
        if (length < 30) continue
        const slot = { start, end: start + length }
        ;(occupiedByDate[dateKey] ??= []).push([slot.start, slot.end])
        usedByDate[dateKey] = used + length
        return slot
    }
    return null
}

// Serialise async work per user so concurrent replans can't race into duplicate slots.
// ponytail: in-process lock, single node process; move to a DB lock if we ever run >1 instance.
const locks = new Map() // userId string -> tail of that user's promise chain
const withUserLock = (userId, fn) => {
    const key = String(userId)
    const run = (locks.get(key) ?? Promise.resolve()).then(fn)
    const tail = run.catch(() => {})
    locks.set(key, tail)
    tail.then(() => {
        if (locks.get(key) === tail) locks.delete(key)
    })
    return run
}

const slotKey = (s) =>
    `${s.itemId}|${s.date}|${s.startTime}|${s.endTime}|${s.title}`

// Rebuild the user's prep schedule, diffing against what's stored so unchanged
// slots keep their DB docs and Google events.
// Blocks are spread backward from the due date (one per day per pass), so a
// Monday test gets prepped on Sunday first, then Saturday, and so on.
// Pinned slots (user-moved) are kept as-is and count against the item's need
// and the daily cap; skipped slots (user-deleted) only keep their window busy.
const replan = async (userId) => {
    const todayKey = toDateKey(new Date())

    const [rules, tasks, events, oldSlots] = await Promise.all([
        Rule.find({ userId }),
        Task.find({
            userId,
            needsPrep: true,
            completed: false,
            dueDate: { $gt: todayKey },
        }),
        Event.find({ userId, needsPrep: true, dueDate: { $gt: todayKey } }),
        PrepSlot.find({ userId }),
    ])

    const config = buildConfig(rules)
    const items = [
        ...tasks.map((t) => ({ item: t, type: 'task' })),
        ...events.map((e) => ({ item: e, type: 'event' })),
    ].sort((a, b) => a.item.dueDate.localeCompare(b.item.dueDate))

    const occupiedByDate = {}
    const usedByDate = {}
    const slots = []
    const warnings = []

    // Pinned/skipped slots only survive while their item is still active
    const activeIds = new Set(items.map(({ item }) => String(item._id)))
    const staleSlots = []
    const pinned = []
    const skipped = []
    const regular = []
    for (const slot of oldSlots) {
        if ((slot.pinned || slot.skipped) && !activeIds.has(String(slot.itemId))) {
            staleSlots.push(slot)
        } else if (slot.skipped) skipped.push(slot)
        else if (slot.pinned) pinned.push(slot)
        else regular.push(slot)
    }

    const pinnedMinutes = {} // itemId -> minutes already pinned
    for (const slot of [...pinned, ...skipped]) {
        const start = toMinutes(slot.startTime)
        const end = toMinutes(slot.endTime)
        ;(occupiedByDate[slot.date] ??= []).push([start, end])
        if (slot.pinned) {
            usedByDate[slot.date] = (usedByDate[slot.date] ?? 0) + (end - start)
            const id = String(slot.itemId)
            pinnedMinutes[id] = (pinnedMinutes[id] ?? 0) + (end - start)
        }
    }

    for (const { item, type } of items) {
        const requested = prepMinutesFor(item, config)
        let remaining = Math.max(0, requested - (pinnedMinutes[String(item._id)] ?? 0))

        // Candidate days: due date - 1 back to the lookback window, never past
        // today. Tasks scale the window by difficulty; events keep 14 days.
        const lookback =
            type === 'task' ? lookbackDaysFor(item.difficulty ?? 3) : EVENT_LOOKBACK_DAYS
        const days = []
        for (let i = 1; i <= lookback; i++) {
            const key = addDays(item.dueDate, -i)
            if (key < todayKey) break
            days.push(key)
        }

        // Pass 0 tries only evenly spread preferred days (n blocks across the
        // window); later passes fall back to one block per day over all days.
        // Each productive pass places >= 30 min, so the loop terminates.
        const n = Math.ceil(remaining / BLOCK_MINUTES)
        const preferred = [
            ...new Set(
                Array.from({ length: n }, (_, i) =>
                    Math.floor((i * days.length) / n)
                ).map((idx) => days[idx])
            ),
        ].filter(Boolean)

        for (let pass = 0; remaining >= 30; pass++) {
            let placedThisPass = false
            for (const dateKey of pass === 0 ? preferred : days) {
                if (remaining < 30) break
                const block = placeBlock(
                    dateKey,
                    Math.min(remaining, BLOCK_MINUTES),
                    config,
                    occupiedByDate,
                    usedByDate
                )
                if (block) {
                    slots.push({
                        userId,
                        itemId: item._id,
                        itemType: type,
                        title: `Prep: ${item.title}`,
                        date: dateKey,
                        startTime: toHHMM(block.start),
                        endTime: toHHMM(block.end),
                    })
                    remaining -= block.end - block.start
                    placedThisPass = true
                }
            }
            // Pass 0 may place nothing when every preferred day is full or
            // blocked; fall through to the all-days pass before giving up.
            if (!placedThisPass && pass > 0) break
        }

        if (remaining >= 30) {
            warnings.push(
                `Could not fit ${Math.round((remaining / 60) * 10) / 10}h of the ${
                    requested / 60
                }h needed for "${item.title}" (due ${item.dueDate}) — free up time or relax a rule.`
            )
        }
    }

    // Diff the plan against the stored regular slots: keep matches (gcalEventId
    // intact), delete the leftovers, insert what's new.
    const available = new Map()
    for (const old of regular) {
        const key = slotKey(old)
        if (!available.has(key)) available.set(key, [])
        available.get(key).push(old)
    }
    const kept = []
    const toInsert = []
    const planned = slots.map((slot) => {
        const match = available.get(slotKey(slot))?.shift()
        if (match) {
            kept.push(match)
            return match
        }
        toInsert.push(slot)
        return slot
    })
    const removedSlots = [...[...available.values()].flat(), ...staleSlots]

    if (removedSlots.length > 0) {
        await PrepSlot.deleteMany({ _id: { $in: removedSlots.map((s) => s._id) } })
    }
    const addedSlots = toInsert.length > 0 ? await PrepSlot.insertMany(toInsert) : []
    const created = new Map(toInsert.map((raw, idx) => [raw, addedSlots[idx]]))

    return {
        slots: [...planned.map((s) => created.get(s) ?? s), ...pinned],
        warnings,
        changed: removedSlots.length > 0 || addedSlots.length > 0,
        removedSlots,
        addedSlots,
    }
}

// Replan and mirror the result to Google Calendar (failures are recorded, never thrown)
const replanAndSync = (user) =>
    withUserLock(user._id, async () => {
        const result = await replan(user._id)
        for (const old of result.removedSlots) {
            await gcal.removeItem(user, old.gcalEventId)
        }
        for (const slot of result.addedSlots) {
            await gcal.pushItem(user, slot, 'slot')
        }
        return result
    })

module.exports = { replan, replanAndSync, withUserLock, prepMinutesFor, buildConfig }
