import { describe, expect, it } from 'vitest'
import { PriorityQueue } from './priority-queue'

describe('PriorityQueue', () => {
  it('gives the lowest priority first, then nothing', () => {
    const queue = new PriorityQueue<string, number>((a, b) => a - b)
    const priorities = [5, 1, 9, 3, 7, 2, 8, 6, 4, 0]
    for (const priority of priorities) queue.enqueue(`v${priority}`, priority)
    expect(priorities.map(() => queue.dequeue())).toEqual([...priorities].sort().map((priority) => `v${priority}`))
    expect([queue.empty(), queue.dequeue()]).toEqual([true, null])
  })

  it('moves an entry up once its priority has been lowered', () => {
    const queue = new PriorityQueue<string, number>((a, b) => a - b)
    for (const [value, priority] of [['a', 1], ['b', 2], ['c', 3]] as const) queue.enqueue(value, priority)
    const index = queue.heap.findIndex((entry) => entry.value === 'c')
    queue.heap[index].priority = 0
    queue.bubbleUp(index)
    expect(queue.dequeue()).toBe('c')
  })
})
