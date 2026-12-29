import { Suspense } from "react"
import { act, render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { preloadable } from "../preloadable"

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>
const boundary = (view: React.ReactNode) => <Suspense fallback={<p>Waiting</p>}>{view}</Suspense>

describe("preloadable", () => {
  it("draws a chunk fetched ahead in the first commit, with no fallback", async () => {
    const View = preloadable(async () => ({ default: Hello }))
    await View.preload()
    render(boundary(<View name="Ada" />))
    expect(screen.getByText("Hello Ada")).toBeTruthy()
    expect(screen.queryByText("Waiting")).toBeNull()
  })

  it("shows the fallback until a chunk nobody fetched has come", async () => {
    let land = (_chunk: { default: typeof Hello }) => {}
    const View = preloadable(() => new Promise<{ default: typeof Hello }>((resolve) => { land = resolve }))
    render(boundary(<View name="Ada" />))
    expect(screen.getByText("Waiting")).toBeTruthy()
    await act(async () => land({ default: Hello }))
    expect(await screen.findByText("Hello Ada")).toBeTruthy()
  })

  it("a preload that fails is tried again by the view", async () => {
    let tries = 0
    const View = preloadable(async () => {
      tries += 1
      if (tries === 1) throw new Error("offline")
      return { default: Hello }
    })
    await View.preload()
    render(boundary(<View name="Ada" />))
    expect(await screen.findByText("Hello Ada")).toBeTruthy()
  })
})
