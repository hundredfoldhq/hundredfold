type Entry<T, K> = { value: T; priority: K };

/** Priority queue kept as a binary min-heap: the lowest priority comes out first. */
export class PriorityQueue<T, K> {
  heap: Entry<T, K>[] = [];
  private readonly compare: (a: K, b: K) => number;

  constructor(compare: (a: K, b: K) => number) {
    this.compare = compare;
  }

  enqueue(value: T, priority: K): void {
    this.heap.push({ value, priority });
    this.bubbleUp(this.heap.length - 1);
  }

  dequeue(): T | null {
    const first = this.heap[0];
    const last = this.heap.pop();
    if (!first || !last) return null;
    if (this.heap.length > 0) {
      this.heap[0] = last;
      this.sinkDown(0);
    }
    return first.value;
  }

  empty(): boolean {
    return this.heap.length === 0;
  }

  /** Restores heap order after the priority at `index` has been lowered. */
  bubbleUp(index: number): void {
    const entry = this.heap[index];
    if (!entry) return;
    let at = index;
    while (at > 0) {
      const parent = Math.floor((at - 1) / 2);
      if (this.compare(entry.priority, this.heap[parent].priority) >= 0) break;
      this.heap[at] = this.heap[parent];
      at = parent;
    }
    this.heap[at] = entry;
  }

  private sinkDown(index: number): void {
    const entry = this.heap[index];
    let at = index;
    for (let child = at * 2 + 1; child < this.heap.length; child = at * 2 + 1) {
      const right = child + 1;
      if (right < this.heap.length && this.isLower(this.heap[right], this.heap[child])) {
        child = right;
      }
      if (!this.isLower(this.heap[child], entry)) break;
      this.heap[at] = this.heap[child];
      at = child;
    }
    this.heap[at] = entry;
  }

  private isLower(a: Entry<T, K>, b: Entry<T, K>): boolean {
    return this.compare(a.priority, b.priority) < 0;
  }
}
