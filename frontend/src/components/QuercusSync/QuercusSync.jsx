import { useState } from 'react'
import { GraduationCap, Loader2 } from 'lucide-react'
import { apiFetch } from '../../api'
import './QuercusSync.scss'

const QuercusSync = ({ onSynced }) => {
    const [busy, setBusy] = useState(false)
    const [result, setResult] = useState(null) // { created, updated, unchanged }
    const [error, setError] = useState(null)

    const sync = async () => {
        setBusy(true)
        setResult(null)
        setError(null)
        try {
            setResult(await apiFetch('/api/quercus/sync', { method: 'POST' }))
            if (onSynced) await onSynced()
        } catch (err) {
            setError(err.message)
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="quercus-sync">
            <button className="quercus-btn" onClick={sync} disabled={busy}>
                {busy ? (
                    <Loader2 size={16} className="spin" />
                ) : (
                    <GraduationCap size={16} />
                )}
                Sync Quercus
            </button>
            {result && (
                <span className="quercus-message">
                    {result.created} created · {result.updated} updated ·{' '}
                    {result.unchanged} unchanged
                </span>
            )}
            {error && <span className="quercus-message error">{error}</span>}
        </div>
    )
}

export default QuercusSync
