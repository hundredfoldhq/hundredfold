import { describe, expect, it } from 'vitest'
import { lineDiff } from '@/lib/tool-summary'
import { nearChanges } from '../calendar/plan/file-changes'
import { withCurrent } from '../calendar/plan/rows'
import { endFromField, hoursLike, hoursLines, hoursProblem, tidyHours } from '../calendar/plan/schedule-form'
import { zoneNames } from '../calendar/plan/time-zones'

describe('a schedule’s hours', () => {
  const office = { mon: [['09:00', '17:00']], tue: [['09:00', '17:00']], thu: [['09:00', '17:00']], fri: [['09:00', '12:00'], ['13:00', '15:00']] } as const

  it('reads as one line for each run of days alike, a day off ending the run', () => {
    expect(hoursLines(office as never)).toEqual(['Mon–Tue 09:00–17:00', 'Thu 09:00–17:00', 'Fri 09:00–12:00, 13:00–15:00'])
    expect(hoursLines({})).toEqual([])
  })

  it.each([
    [{ mon: [['09:00', '09:00']] }, 'Monday: an end must be after its start'],
    [{ tue: [['13:00', '15:00'], ['09:00', '13:30']] }, 'Tuesday: two times overlap'],
    [{ wed: [['', '10:00']] }, 'Wednesday: give every time'],
    [{ wed: [['22:00', '24:00'], ['20:00', '22:00']] }, null],
  ])('checks %j', (weekly, problem) => {
    expect(hoursProblem(weekly as never)).toBe(problem)
  })

  it('is sent sorted and without its days off, midnight as 24:00', () => {
    expect(tidyHours({ mon: [['13:00', '15:00'], ['09:00', '12:00']], sat: [] })).toEqual({ mon: [['09:00', '12:00'], ['13:00', '15:00']] })
    expect(endFromField('00:00')).toBe('24:00')
  })

  it('starts a day turned on from the working day nearest it', () => {
    expect(hoursLike({ fri: [['10:00', '16:00']] }, 'sat')).toEqual([['10:00', '16:00']])
    expect(hoursLike({}, 'mon')).toEqual([['09:00', '17:30']])
  })
})

it('keeps the file’s own number among the choices', () => {
  expect(withCurrent([0, 5, 10], 7)).toEqual([0, 5, 7, 10])
  expect(withCurrent([0, 5, 10], 5)).toEqual([0, 5, 10])
})

it('offers UTC and the zone in use even where the browser does not list them', () => {
  expect(zoneNames('Mars/Base')).toEqual(expect.arrayContaining(['UTC', 'Mars/Base', 'Europe/London']))
})

it('shows changed lines with two around them and one gap for the rest', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f']
  const lines = nearChanges(lineDiff(before, ['a', 'b', 'c', 'd', 'e', 'x']))
  expect(lines.map((line) => line.sign + line.text)).toEqual(['…', ' d', ' e', '-f', '+x'])
})
