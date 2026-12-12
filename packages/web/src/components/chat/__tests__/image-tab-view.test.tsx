import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ImageTabView } from '../image-tab-view'
import { DocView } from '../doc-view'

const image = { url: '/api/files/shot-1', name: 'tool-image.png' }

describe('an image tab', () => {
  it('shows the picture from the gateway file route, with a download link', () => {
    render(<ImageTabView image={image} />)
    expect((screen.getByTestId('image-tab-image') as HTMLImageElement).getAttribute('src')).toBe('/api/files/shot-1')
    expect(screen.getByRole('link', { name: 'Download tool-image.png' }).getAttribute('href')).toBe('/api/files/shot-1')
  })

  it('says so when the picture cannot be loaded, rather than showing a broken image', () => {
    render(<ImageTabView image={image} />)
    fireEvent.error(screen.getByTestId('image-tab-image'))
    expect(screen.getByRole('alert').textContent).toContain('tool-image.png could not be loaded')
    expect(screen.queryByTestId('image-tab-image')).toBeNull()
  })

  it('is what a document tab of the image kind draws', async () => {
    render(<DocView doc={{ kind: 'image', image }} />)
    expect(await screen.findByTestId('image-tab-image')).toBeTruthy()
  })
})
