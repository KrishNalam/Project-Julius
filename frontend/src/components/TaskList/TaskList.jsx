import { useState } from 'react'
import {
    AlertTriangle,
    Check,
    Circle,
    Flag,
    Pencil,
    Trash2,
    X,
} from 'lucide-react'
import { formatDueDate, isOverdue, parseDueDate } from '../../utils/date'
import './TaskList.scss'

const getPriorityClass = (priority) =>
    priority ? `${priority}-priority` : ''

const DIFFICULTIES = [1, 2, 3, 4, 5]

const TaskList = ({
    tasks,
    onToggleTask,
    onDeleteTask,
    onToggleFlag,
    onSetDifficulty,
    onUpdateTask,
}) => {
    const [editingId, setEditingId] = useState(null)
    const [draft, setDraft] = useState({ title: '', dueDate: '' })
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState(null)

    const startEdit = (task) => {
        setEditingId(task.id)
        setDraft({ title: task.title, dueDate: task.dueDate ?? '' })
        setError(null)
    }

    const cancelEdit = () => {
        setEditingId(null)
        setError(null)
    }

    const saveEdit = async (e) => {
        e.preventDefault()
        const title = draft.title.trim()
        if (!title) {
            setError('Title cannot be empty')
            return
        }
        setSaving(true)
        setError(null)
        try {
            await onUpdateTask(editingId, { title, dueDate: draft.dueDate })
            setEditingId(null)
        } catch (err) {
            setError(err.message)
        } finally {
            setSaving(false)
        }
    }

    if (tasks.length === 0) {
        return (
            <div className="empty-state">
                <p>No tasks yet. Add your first task above!</p>
            </div>
        )
    }

    // Sort by due date (tasks without one go last), completed tasks at the bottom
    const sortedTasks = [...tasks].sort((a, b) => {
        if (a.completed !== b.completed) return a.completed ? 1 : -1
        const aDate = parseDueDate(a.dueDate)
        const bDate = parseDueDate(b.dueDate)
        if (!aDate && !bDate) return 0
        if (!aDate) return 1
        if (!bDate) return -1
        return aDate - bDate
    })

    return (
        <div className="task-list">
            {sortedTasks.map((task) => (
                <div
                    key={task.id}
                    className={`task-item ${getPriorityClass(task.priority)} ${
                        task.completed ? 'completed' : ''
                    }`}
                >
                    {editingId === task.id ? (
                    <form className="task-edit" onSubmit={saveEdit}>
                        <input
                            type="text"
                            className="edit-title"
                            value={draft.title}
                            onChange={(e) =>
                                setDraft({ ...draft, title: e.target.value })
                            }
                            aria-label="Title"
                            autoFocus
                        />
                        <input
                            type="date"
                            value={draft.dueDate}
                            onChange={(e) =>
                                setDraft({ ...draft, dueDate: e.target.value })
                            }
                            aria-label="Due date"
                        />
                        <button
                            type="submit"
                            className="task-btn complete-btn"
                            disabled={saving}
                            title="Save"
                        >
                            <Check size={18} />
                        </button>
                        <button
                            type="button"
                            className="task-btn delete-btn"
                            onClick={cancelEdit}
                            title="Cancel"
                        >
                            <X size={18} />
                        </button>
                        {error && <span className="edit-error">{error}</span>}
                    </form>
                    ) : (
                    <>
                    <div className="task-content">
                        <div className="task-title">
                            {task.quercus?.courseCode &&
                                !task.title.startsWith(
                                    `${task.quercus.courseCode}: `
                                ) && (
                                    <span className="course-code">
                                        {task.quercus.courseCode}
                                    </span>
                                )}
                            {task.title}
                            {task.gcalSyncError && (
                                <span
                                    className="sync-error"
                                    title={task.gcalSyncError}
                                >
                                    <AlertTriangle size={14} />
                                </span>
                            )}
                        </div>
                        {task.description && (
                            <div className="task-description">
                                {task.description}
                            </div>
                        )}
                        <div className="task-details">
                            <span
                                className={
                                    !task.completed && isOverdue(task.dueDate)
                                        ? 'overdue'
                                        : ''
                                }
                            >
                                Due: {formatDueDate(task.dueDate)}
                            </span>
                            <span
                                className={`difficulty-badge level-${
                                    task.difficulty ?? 3
                                }`}
                                title={`Difficulty ${task.difficulty ?? 3} of 5`}
                            >
                                D{task.difficulty ?? 3}
                            </span>
                        </div>
                    </div>
                    <div className="task-actions">
                        {onUpdateTask && (
                            <button
                                className="task-btn"
                                onClick={() => startEdit(task)}
                                title="Edit title and due date"
                            >
                                <Pencil size={18} />
                            </button>
                        )}
                        {onSetDifficulty && (
                            <select
                                className="difficulty-select"
                                value={task.difficulty ?? 3}
                                onChange={(e) =>
                                    onSetDifficulty(task, Number(e.target.value))
                                }
                                title="Override difficulty"
                                aria-label="Difficulty"
                            >
                                {DIFFICULTIES.map((n) => (
                                    <option key={n} value={n}>
                                        {n}
                                    </option>
                                ))}
                            </select>
                        )}
                        {onToggleFlag && task.dueDate && (
                            <button
                                className={`task-btn flag-btn ${
                                    task.needsPrep ? 'flagged' : ''
                                }`}
                                onClick={() => onToggleFlag(task)}
                                title={
                                    task.needsPrep
                                        ? `Flagged — ${
                                              task.prepHours == null
                                                  ? 'auto'
                                                  : `${task.prepHours}h`
                                          } prep scheduled`
                                        : 'Flag for prep time'
                                }
                            >
                                <Flag size={18} />
                            </button>
                        )}
                        <button
                            className="task-btn complete-btn"
                            onClick={() => onToggleTask(task.id)}
                            title={
                                task.completed
                                    ? 'Mark as incomplete'
                                    : 'Mark as complete'
                            }
                        >
                            {task.completed ? (
                                <Check size={18} />
                            ) : (
                                <Circle size={18} />
                            )}
                        </button>
                        <button
                            className="task-btn delete-btn"
                            onClick={() => onDeleteTask(task.id)}
                            title="Delete task"
                        >
                            <Trash2 size={18} />
                        </button>
                    </div>
                    </>
                    )}
                </div>
            ))}
        </div>
    )
}

export default TaskList
