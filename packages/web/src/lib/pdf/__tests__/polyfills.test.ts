import { afterEach, describe, expect, it } from 'vitest'
import { installPdfPolyfills } from '@/lib/pdf/polyfills'

const promise = Promise as { withResolvers?: unknown }
const buffers = ArrayBuffer.prototype as { transferToFixedLength?: unknown }
const originals = { withResolvers: promise.withResolvers, transfer: buffers.transferToFixedLength }

function remove(target: object, key: string) {
  Object.defineProperty(target, key, { value: undefined, configurable: true, writable: true })
  Reflect.deleteProperty(target, key)
}

afterEach(() => {
  Object.defineProperty(Promise, 'withResolvers', { value: originals.withResolvers, configurable: true, writable: true })
  Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', { value: originals.transfer, configurable: true, writable: true })
})

describe('the builtins an older web view lacks', () => {
  it('gives Promise.withResolvers its promise and both settle functions', async () => {
    remove(Promise, 'withResolvers')
    installPdfPolyfills()
    const { promise: settled, resolve } = (Promise as unknown as { withResolvers: <T>() => { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } }).withResolvers<number>()
    resolve(7)
    expect(await settled).toBe(7)
    const rejected = (Promise as unknown as { withResolvers: () => { promise: Promise<void>; reject: (reason?: unknown) => void } }).withResolvers()
    rejected.reject(new Error('no'))
    await expect(rejected.promise).rejects.toThrow('no')
  })

  it('cuts an ArrayBuffer to the length asked, keeping its bytes', () => {
    remove(ArrayBuffer.prototype, 'transferToFixedLength')
    installPdfPolyfills()
    const source = new Uint8Array([1, 2, 3, 4, 5, 6]).buffer as ArrayBuffer & { transferToFixedLength: (length?: number) => ArrayBuffer }
    expect([...new Uint8Array(source.transferToFixedLength(4))]).toEqual([1, 2, 3, 4])
    expect(source.transferToFixedLength().byteLength).toBe(6)
    expect(source.transferToFixedLength(8).byteLength).toBe(8)
  })

  it('leaves a builtin that exists as it is', () => {
    const marker = function marker() {}
    Object.defineProperty(Promise, 'withResolvers', { value: marker, configurable: true, writable: true })
    Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', { value: marker, configurable: true, writable: true })
    installPdfPolyfills()
    expect(promise.withResolvers).toBe(marker)
    expect(buffers.transferToFixedLength).toBe(marker)
  })
})
