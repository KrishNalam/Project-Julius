const { describe, it, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { mock } = require('node:test')
const { QuercusError, canvasGetAll, fetchQuercusItems } = require('../services/quercus')

const BASE = 'https://canvas.test'
const opts = { baseUrl: BASE, token: 'tok123' }

const json = (body, { status = 200, link } = {}) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...(link ? { link } : {}) },
    })

// routes: array of [substring, handler|response]; first match wins
function mockCanvas(routes) {
    const calls = []
    mock.method(globalThis, 'fetch', async (url, init) => {
        calls.push({ url: String(url), init })
        for (const [needle, r] of routes) {
            if (String(url).includes(needle)) return typeof r === 'function' ? r(url) : r.clone()
        }
        throw new Error('unmocked url ' + url)
    })
    return calls
}

describe('canvas', () => {
    afterEach(() => mock.restoreAll())

    describe('canvasGetAll', () => {
        it('follows Link rel="next" across pages and sends the bearer token', async () => {
            const calls = mockCanvas([
                [
                    'page=3',
                    () => json([{ id: 3 }]),
                ],
                [
                    'page=2',
                    () =>
                        json([{ id: 2 }], {
                            link: `<${BASE}/api/v1/x?page=1>; rel="first", <${BASE}/api/v1/x?page=3>; rel="next"`,
                        }),
                ],
                [
                    '/api/v1/x',
                    () =>
                        json([{ id: 1 }], {
                            link: `<${BASE}/api/v1/x?page=2>; rel="next", <${BASE}/api/v1/x?page=3>; rel="last"`,
                        }),
                ],
            ])
            const all = await canvasGetAll('/api/v1/x', opts)
            assert.deepEqual(all.map((x) => x.id), [1, 2, 3])
            assert.equal(calls.length, 3)
            assert.equal(calls[1].url, `${BASE}/api/v1/x?page=2`)
            for (const c of calls) assert.equal(c.init.headers.Authorization, 'Bearer tok123')
        })

        it('maps 401 → QuercusError 401', async () => {
            mockCanvas([['/api/v1', () => json({ errors: [] }, { status: 401 })]])
            await assert.rejects(canvasGetAll('/api/v1/x', opts), (e) => {
                assert.ok(e instanceof QuercusError)
                assert.equal(e.status, 401)
                assert.match(e.message, /token is invalid or expired/)
                return true
            })
        })

        it('maps other 4xx and 5xx → 502 mentioning the Canvas status', async () => {
            for (const status of [403, 404, 429, 500, 503]) {
                mockCanvas([['/api/v1', () => json({}, { status })]])
                await assert.rejects(canvasGetAll('/api/v1/x', opts), (e) => {
                    assert.ok(e instanceof QuercusError)
                    assert.equal(e.status, 502)
                    assert.ok(e.message.includes(String(status)))
                    return true
                })
                mock.restoreAll()
            }
        })

        it('maps a rejected fetch → 502 "Could not reach Quercus"', async () => {
            mock.method(globalThis, 'fetch', async () => {
                throw new TypeError('fetch failed')
            })
            await assert.rejects(canvasGetAll('/api/v1/x', opts), (e) => {
                assert.ok(e instanceof QuercusError)
                assert.equal(e.status, 502)
                assert.equal(e.message, 'Could not reach Quercus')
                return true
            })
        })
    })

    describe('fetchQuercusItems', () => {
        const courses = [
            { id: 11, course_code: 'CSC108', apply_assignment_group_weights: true },
            { id: 22, course_code: 'MAT137', apply_assignment_group_weights: false },
        ]
        const groups11 = [
            {
                id: 1,
                group_weight: 40,
                assignments: [
                    {
                        id: 101,
                        name: 'A1',
                        due_at: '2030-03-05T15:00:00Z',
                        points_possible: 10,
                        submission_types: ['online_upload'],
                        html_url: 'https://canvas.test/courses/11/assignments/101',
                        published: true,
                    },
                    {
                        id: 102,
                        name: 'A2',
                        due_at: null,
                        points_possible: 30,
                        submission_types: ['online_upload'],
                        html_url: 'u2',
                        published: true,
                    },
                    {
                        id: 103,
                        name: 'Hidden',
                        due_at: null,
                        points_possible: 60,
                        submission_types: [],
                        html_url: 'u3',
                        published: false,
                    },
                ],
            },
            {
                id: 2,
                group_weight: 60,
                assignments: [
                    {
                        id: 104,
                        name: 'Midterm',
                        due_at: '2030-04-01T12:00:00Z',
                        points_possible: 50,
                        quiz_id: 9,
                        is_quiz_assignment: true,
                        submission_types: ['online_quiz'],
                        html_url: 'u4',
                        published: true,
                    },
                ],
            },
        ]
        const groups22 = [
            {
                id: 3,
                group_weight: 25,
                assignments: [
                    {
                        id: 201,
                        name: 'PS1',
                        due_at: '2030-02-01T12:00:00Z',
                        points_possible: 20,
                        submission_types: ['online_quiz'],
                        html_url: 'u5',
                        published: true,
                    },
                ],
            },
        ]

        it('normalizes items across courses with effective weight and quiz detection', async () => {
            const calls = mockCanvas([
                ['/courses/11/assignment_groups', () => json(groups11)],
                ['/courses/22/assignment_groups', () => json(groups22)],
                ['/api/v1/courses?', () => json(courses)],
            ])
            const items = await fetchQuercusItems(opts)
            assert.equal(items.length, 4) // unpublished skipped
            const by = Object.fromEntries(items.map((i) => [i.assignmentId, i]))

            const d = new Date('2030-03-05T15:00:00Z')
            const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
            assert.deepEqual(by['101'], {
                assignmentId: '101',
                courseId: '11',
                courseCode: 'CSC108',
                title: 'A1',
                dueDate: local,
                points: 10,
                isQuiz: false,
                url: 'https://canvas.test/courses/11/assignments/101',
                groupWeight: 40,
                weight: (40 * 10) / 40, // Σpoints of published = 40 (hidden excluded)
            })
            assert.equal(by['101'].weight, 10)
            assert.equal(by['102'].weight, 30)
            assert.equal(by['102'].dueDate, '')
            assert.equal(by['104'].weight, 60)
            assert.equal(by['104'].isQuiz, true)
            assert.equal(by['103'], undefined)

            // course without group weights → null
            assert.equal(by['201'].groupWeight, null)
            assert.equal(by['201'].weight, null)
            assert.equal(by['201'].isQuiz, true)
            assert.equal(by['201'].courseCode, 'MAT137')

            // never calls /quizzes
            assert.ok(calls.every((c) => !c.url.includes('/quizzes')))
        })

        it('an assignment with quiz_id yields exactly one item, typed as quiz', async () => {
            const calls = mockCanvas([
                [
                    '/assignment_groups',
                    () =>
                        json([
                            {
                                group_weight: 100,
                                assignments: [
                                    {
                                        id: 7,
                                        name: 'Quiz 1',
                                        points_possible: 5,
                                        quiz_id: 55,
                                        submission_types: [],
                                        published: true,
                                    },
                                ],
                            },
                        ]),
                ],
                ['/api/v1/courses?', () => json([courses[0]])],
            ])
            const items = await fetchQuercusItems(opts)
            assert.equal(items.length, 1)
            assert.equal(items[0].isQuiz, true)
            assert.ok(calls.every((c) => !c.url.includes('/quizzes')))
        })

        it('null weights when Σpoints is 0', async () => {
            mockCanvas([
                [
                    '/assignment_groups',
                    () =>
                        json([
                            {
                                group_weight: 50,
                                assignments: [
                                    { id: 1, name: 'x', points_possible: 0, published: true },
                                    { id: 2, name: 'y', points_possible: null, published: true },
                                ],
                            },
                        ]),
                ],
                ['/api/v1/courses?', () => json([courses[0]])],
            ])
            const items = await fetchQuercusItems(opts)
            assert.equal(items.length, 2)
            for (const i of items) {
                assert.equal(i.weight, null)
                assert.equal(i.groupWeight, null)
            }
        })

        it('paginates courses and skips a course returning 403/404 (reported in skipped)', async () => {
            mockCanvas([
                ['/courses/11/assignment_groups', () => json(groups11)],
                ['/courses/22/assignment_groups', () => json({}, { status: 404 })],
                ['/courses/33/assignment_groups', () => json({}, { status: 403 })],
                ['page=2', () => json([{ id: 33, course_code: 'PHY100' }])],
                [
                    '/api/v1/courses?',
                    () =>
                        json([courses[0], courses[1]], {
                            link: `<${BASE}/api/v1/courses?page=2>; rel="next"`,
                        }),
                ],
            ])
            const items = await fetchQuercusItems(opts)
            assert.equal(items.length, 3)
            assert.deepEqual(
                items.skipped.map((s) => [s.courseId, s.status]),
                [
                    ['22', 404],
                    ['33', 403],
                ]
            )
        })

        it('token-level 401 (even on a course call) fails the whole fetch', async () => {
            mockCanvas([
                ['/assignment_groups', () => json({}, { status: 401 })],
                ['/api/v1/courses?', () => json(courses)],
            ])
            await assert.rejects(fetchQuercusItems(opts), (e) => e.status === 401)
        })

        it('5xx on a course fails the whole fetch with 502', async () => {
            mockCanvas([
                ['/assignment_groups', () => json({}, { status: 500 })],
                ['/api/v1/courses?', () => json(courses)],
            ])
            await assert.rejects(fetchQuercusItems(opts), (e) => e.status === 502)
        })

        it('network failure → 502', async () => {
            mock.method(globalThis, 'fetch', async () => {
                throw new Error('ECONNREFUSED')
            })
            await assert.rejects(fetchQuercusItems(opts), (e) => e.status === 502 && /Could not reach/.test(e.message))
        })
    })
})
