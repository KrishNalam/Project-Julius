import { useEffect, useState } from 'react'
import {
    CalendarCheck,
    Save,
    GraduationCap,
    Loader2,
    RefreshCw,
    Repeat,
    Unlink,
} from 'lucide-react'
import { apiFetch } from '../../api'
import './Settings.scss'

const Settings = ({ onQuercusSaved }) => {
    const [settings, setSettings] = useState(null) // GET /api/settings
    const [loadError, setLoadError] = useState(null)

    // Quercus form
    const [tokenInput, setTokenInput] = useState('')
    const [baseUrlInput, setBaseUrlInput] = useState('')
    const [quercusBusy, setQuercusBusy] = useState(false)
    const [quercusMsg, setQuercusMsg] = useState(null) // { text, error }

    // Google card
    const [googleBusy, setGoogleBusy] = useState(false)
    const [googleMsg, setGoogleMsg] = useState(null) // { text, error }

    // Calendar picker
    const [calendars, setCalendars] = useState([])
    const [selectedCal, setSelectedCal] = useState('')
    const [calBusy, setCalBusy] = useState(false)
    const [calMsg, setCalMsg] = useState(null) // { text, error }

    const applySettings = (data) => {
        setSettings(data)
        setBaseUrlInput(data.quercus.baseUrl ?? '')
    }

    const loadSettings = async () => {
        try {
            const data = await apiFetch('/api/settings')
            applySettings(data)
            return data
        } catch (err) {
            setLoadError(err.message)
            return null
        }
    }

    const loadCalendars = async () => {
        try {
            const data = await apiFetch('/api/google/calendars')
            setCalendars(data.calendars)
            setSelectedCal(data.selected ?? '')
            setCalMsg(null)
        } catch (err) {
            setCalendars([])
            setCalMsg({ text: err.message, error: true })
        }
    }

    const googleConnected = settings?.google.connected

    useEffect(() => {
        loadSettings()

        // Returning from the Google consent screen (?google=connected|denied|error)
        const params = new URLSearchParams(window.location.search)
        const result = params.get('google')
        if (result) {
            window.history.replaceState({}, '', window.location.pathname)
            if (result === 'connected') {
                setGoogleMsg({
                    text: 'Google Calendar connected — your items are synced.',
                })
            } else if (result === 'denied') {
                setGoogleMsg({ text: 'Google connection was cancelled.' })
            } else {
                setGoogleMsg({
                    text: 'Google connection failed. Try again.',
                    error: true,
                })
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        if (googleConnected) loadCalendars()
        else {
            setCalendars([])
            setSelectedCal('')
        }
    }, [googleConnected])

    // ── Quercus ──────────────────────────────────────────────
    const saveQuercus = async (body, successText) => {
        setQuercusBusy(true)
        setQuercusMsg(null)
        try {
            const quercus = await apiFetch('/api/settings/quercus', {
                method: 'PUT',
                body,
            })
            setSettings((prev) => ({ ...prev, quercus }))
            setBaseUrlInput(quercus.baseUrl ?? '')
            setTokenInput('')
            setQuercusMsg({ text: successText })
            if (onQuercusSaved) await onQuercusSaved()
        } catch (err) {
            setQuercusMsg({ text: err.message, error: true })
        } finally {
            setQuercusBusy(false)
        }
    }

    const submitQuercus = (e) => {
        e.preventDefault()
        // Empty token field = leave unchanged, so only send it when typed
        const body = { baseUrl: baseUrlInput.trim() }
        if (tokenInput.trim()) body.token = tokenInput.trim()
        saveQuercus(body, 'Quercus settings saved.')
    }

    const clearQuercusToken = () => saveQuercus({ token: '' }, 'Token cleared.')

    // ── Google ───────────────────────────────────────────────
    const goToGoogleAuth = async () => {
        const { url } = await apiFetch('/api/google/auth-url')
        window.location.href = url
    }

    const connect = async () => {
        setGoogleBusy(true)
        setGoogleMsg(null)
        try {
            await goToGoogleAuth()
        } catch (err) {
            setGoogleMsg({ text: err.message, error: true })
            setGoogleBusy(false)
        }
    }

    const switchAccount = async () => {
        setGoogleBusy(true)
        setGoogleMsg(null)
        try {
            await apiFetch('/api/google/disconnect', { method: 'DELETE' })
            await goToGoogleAuth()
        } catch (err) {
            setGoogleMsg({ text: err.message, error: true })
            setGoogleBusy(false)
            await loadSettings()
        }
    }

    const disconnect = async () => {
        setGoogleBusy(true)
        setGoogleMsg(null)
        try {
            await apiFetch('/api/google/disconnect', { method: 'DELETE' })
            await loadSettings()
            setGoogleMsg({ text: 'Google Calendar disconnected.' })
        } catch (err) {
            setGoogleMsg({ text: err.message, error: true })
        } finally {
            setGoogleBusy(false)
        }
    }

    const syncNow = async () => {
        setGoogleBusy(true)
        setGoogleMsg(null)
        try {
            const { synced, failed } = await apiFetch('/api/google/sync', {
                method: 'POST',
            })
            let text = `Synced ${synced} item${synced === 1 ? '' : 's'} to Google Calendar.`
            if (failed > 0) text += ` ${failed} failed.`
            setGoogleMsg({ text, error: failed > 0 })
        } catch (err) {
            setGoogleMsg({ text: err.message, error: true })
        } finally {
            setGoogleBusy(false)
        }
    }

    // ── Calendar picker ──────────────────────────────────────
    const saveCalendar = async () => {
        if (!selectedCal) return
        setCalBusy(true)
        setCalMsg(null)
        try {
            const { calendarId, moved, failed } = await apiFetch(
                '/api/google/calendar',
                { method: 'PUT', body: { calendarId: selectedCal } }
            )
            let text = `Moved ${moved} event${moved === 1 ? '' : 's'}`
            if (failed > 0) text += ` · ${failed} failed — will retry on next sync`
            setCalMsg({ text, error: failed > 0 })
            setSettings((prev) => ({
                ...prev,
                google: { ...prev.google, calendarId },
            }))
            // A new calendar was created — refresh the list so it shows up
            await loadCalendarsKeepMessage(calendarId)
        } catch (err) {
            setCalMsg({ text: err.message, error: true })
        } finally {
            setCalBusy(false)
        }
    }

    const loadCalendarsKeepMessage = async (calendarId) => {
        try {
            const data = await apiFetch('/api/google/calendars')
            setCalendars(data.calendars)
            setSelectedCal(data.selected ?? calendarId ?? '')
        } catch {
            /* keep the current list; the move itself succeeded */
        }
    }

    const msgEl = (msg) =>
        msg && (
            <span className={`settings-message ${msg.error ? 'error' : ''}`}>
                {msg.text}
            </span>
        )

    if (!settings) {
        return (
            <div className="settings">
                {loadError ? (
                    <span className="settings-message error">{loadError}</span>
                ) : (
                    <Loader2 size={24} className="spin" />
                )}
            </div>
        )
    }

    const { quercus, google } = settings

    // Busy-time status (backend M3) — absent on older backends → render nothing
    const busy = google.busy
    let busyText = null
    if (busy) {
        if (!busy.on) busyText = 'Off — connect Google'
        else if (busy.error) busyText = `On · ${busy.error}`
        else if (busy.lastReadAt)
            busyText = `On · last read ${new Date(busy.lastReadAt).toLocaleString()}`
        else busyText = 'On · not read yet'
    }

    return (
        <div className="settings">
            {/* Quercus */}
            <section className="settings-card">
                <h2 className="section-title">
                    <GraduationCap size={20} />
                    Quercus
                </h2>
                <form className="settings-form" onSubmit={submitQuercus}>
                    <label htmlFor="quercus-base-url">Base URL</label>
                    <input
                        id="quercus-base-url"
                        type="url"
                        value={baseUrlInput}
                        onChange={(e) => setBaseUrlInput(e.target.value)}
                        placeholder="https://q.utoronto.ca"
                    />

                    <label htmlFor="quercus-token">Access token</label>
                    <div className="settings-token-status">
                        {quercus.token ? (
                            <>
                                <code>{quercus.token}</code>
                                <span className="settings-note">
                                    {quercus.tokenSource === 'env'
                                        ? 'from .env'
                                        : 'saved to your account'}
                                </span>
                            </>
                        ) : (
                            <span className="settings-note">No token set</span>
                        )}
                    </div>
                    <input
                        id="quercus-token"
                        type="password"
                        autoComplete="off"
                        value={tokenInput}
                        onChange={(e) => setTokenInput(e.target.value)}
                        placeholder="Paste a new token (leave empty to keep current)"
                    />

                    <div className="settings-actions">
                        <button
                            type="submit"
                            className="settings-btn primary"
                            disabled={quercusBusy}
                        >
                            {quercusBusy && <Loader2 size={16} className="spin" />}
                            Save
                        </button>
                        <button
                            type="button"
                            className="settings-btn subtle"
                            onClick={clearQuercusToken}
                            disabled={quercusBusy || quercus.tokenSource !== 'user'}
                        >
                            Clear token
                        </button>
                        {msgEl(quercusMsg)}
                    </div>
                </form>
            </section>

            {/* Google */}
            <section className="settings-card">
                <h2 className="section-title">
                    <CalendarCheck size={20} />
                    Google Calendar
                </h2>

                {!google.configured ? (
                    <span className="settings-note">
                        Google sync not configured — see backend/.env.example
                    </span>
                ) : google.connected ? (
                    <>
                        <div className="settings-status">
                            <span className="settings-connected">
                                <CalendarCheck size={16} />
                                Connected
                            </span>
                            <span className="settings-note">
                                {google.email ?? 'reconnect to see account'}
                            </span>
                        </div>
                        <div className="settings-actions">
                            <button
                                className="settings-btn"
                                onClick={syncNow}
                                disabled={googleBusy}
                            >
                                {googleBusy ? (
                                    <Loader2 size={16} className="spin" />
                                ) : (
                                    <RefreshCw size={16} />
                                )}
                                Sync now
                            </button>
                            <button
                                className="settings-btn"
                                onClick={switchAccount}
                                disabled={googleBusy}
                            >
                                <Repeat size={16} />
                                Switch account
                            </button>
                            <button
                                className="settings-btn subtle"
                                onClick={disconnect}
                                disabled={googleBusy}
                            >
                                <Unlink size={16} />
                                Disconnect
                            </button>
                        </div>
                    </>
                ) : (
                    <div className="settings-actions">
                        <button
                            className="settings-btn primary"
                            onClick={connect}
                            disabled={googleBusy}
                        >
                            {googleBusy ? (
                                <Loader2 size={16} className="spin" />
                            ) : (
                                <CalendarCheck size={16} />
                            )}
                            Connect Google
                        </button>
                    </div>
                )}
                {busyText && (
                    <div className="settings-busy">
                        <span className="settings-note">Busy times:</span>
                        <span
                            className={`settings-busy-text ${
                                busy.on && busy.error ? 'error' : ''
                            }`}
                        >
                            {busyText}
                        </span>
                    </div>
                )}
                {msgEl(googleMsg)}

                {/* Target calendar picker */}
                {google.configured && google.connected && (
                    <div className="settings-calendar">
                        <label htmlFor="google-calendar">Target calendar</label>
                        <div className="settings-actions">
                            <select
                                id="google-calendar"
                                value={selectedCal}
                                onChange={(e) => setSelectedCal(e.target.value)}
                                disabled={calBusy}
                            >
                                {!selectedCal && (
                                    <option value="" disabled>
                                        Choose a calendar…
                                    </option>
                                )}
                                {calendars.map((cal) => (
                                    <option key={cal.id} value={cal.id}>
                                        {cal.summary}
                                        {cal.primary ? ' (primary)' : ''}
                                    </option>
                                ))}
                                <option value="new">Create 'Julius' calendar</option>
                            </select>
                            <button
                                className="settings-btn primary"
                                onClick={saveCalendar}
                                disabled={calBusy || !selectedCal}
                            >
                                {calBusy ? (
                                    <Loader2 size={16} className="spin" />
                                ) : (
                                    <Save size={16} />
                                )}
                                Save
                            </button>
                            {msgEl(calMsg)}
                        </div>
                    </div>
                )}
            </section>
        </div>
    )
}

export default Settings
