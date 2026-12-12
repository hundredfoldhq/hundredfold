import { describe, expect, it } from 'vitest'
import { splitImagePaths } from '../image-path-links'

const paths = (line: string) => splitImagePaths(line).filter((s) => s.imagePath).map((s) => s.text)

describe('splitImagePaths', () => {
  it('finds absolute, home and relative picture paths in a line and keeps the text between them', () => {
    expect(splitImagePaths('a /tmp/x/one.png, ~/p/two.JPEG and shots/three.webp.')).toEqual([
      { text: 'a ' },
      { text: '/tmp/x/one.png', imagePath: true },
      { text: ', ' },
      { text: '~/p/two.JPEG', imagePath: true },
      { text: ' and ' },
      { text: 'shots/three.webp', imagePath: true },
      { text: '.' },
    ])
  })

  it('returns the line untouched when it names no picture', () => {
    expect(splitImagePaths('nothing here: /tmp/notes.txt')).toEqual([{ text: 'nothing here: /tmp/notes.txt' }])
    expect(splitImagePaths('')).toEqual([{ text: '' }])
  })

  it('does not cut a picture path out of a web address or a longer file name', () => {
    expect(paths('https://example.com/a/b.png')).toEqual([])
    expect(paths('file:///tmp/a.png')).toEqual([])
    expect(paths('/tmp/a.png.bak')).toEqual([])
    expect(paths('/tmp/a.pngx')).toEqual([])
  })

  it('takes a path wrapped in quotes or brackets, and one followed by a line number', () => {
    expect(paths(`open "/tmp/a.png" or (/tmp/b.gif) or /tmp/c.png:42`)).toEqual(['/tmp/a.png', '/tmp/b.gif', '/tmp/c.png'])
  })
})
