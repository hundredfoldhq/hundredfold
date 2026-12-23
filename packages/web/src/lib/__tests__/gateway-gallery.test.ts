import { afterEach, describe, expect, it } from "vitest"
import { clearGalleries, galleryOf, rememberGallery } from "../gateway-gallery"

const file = (id: string) => ({ url: `/api/files/${id}`, name: `${id}.png` })

afterEach(() => clearGalleries())

describe("gateway gallery", () => {
  it("returns the group a picture was filed in, in order, from any member", () => {
    rememberGallery([file("a"), file("b"), file("c")])
    expect(galleryOf(file("b")).map((member) => member.name)).toEqual(["a.png", "b.png", "c.png"])
    expect(galleryOf(file("c"))).toHaveLength(3)
  })

  it("is just the picture itself when nothing was filed, or only one picture was", () => {
    rememberGallery([file("a")])
    expect(galleryOf(file("a"))).toEqual([file("a")])
    expect(galleryOf(file("z"))).toEqual([file("z")])
  })

  it("lists a picture once, and a later group replaces the earlier one for its members", () => {
    rememberGallery([file("a"), file("b"), file("a")])
    expect(galleryOf(file("a"))).toHaveLength(2)
    rememberGallery([file("a")])
    expect(galleryOf(file("a"))).toEqual([file("a")])
  })

  it("keeps a bounded number of pictures, forgetting the oldest first", () => {
    rememberGallery([file("old1"), file("old2")])
    for (let group = 0; group < 210; group += 1) rememberGallery([file(`g${group}a`), file(`g${group}b`)])
    expect(galleryOf(file("old1"))).toHaveLength(1)
    expect(galleryOf(file("g209a"))).toHaveLength(2)
  })
})
