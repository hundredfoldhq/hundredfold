import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { EmployeePicker } from '../employee-picker'

vi.mock('@/components/ui/employee-avatar', () => ({
  EmployeeAvatar: ({ name, size }: { name: string; size?: number }) => (
    <span data-testid={`avatar-${name}`} style={{ width: size, height: size }}>
      {name.charAt(0).toUpperCase()}
    </span>
  ),
}))

const employees = [
  { name: 'lead-developer', displayName: 'Lead Developer', department: 'platform', rank: 'senior' as const },
  { name: 'content-lead', displayName: 'Content Lead', department: 'content', rank: 'manager' as const },
  { name: 'content-writer', displayName: 'Content Writer', department: 'content', rank: 'employee' as const },
]

describe('EmployeePicker', () => {
  let onSelect: ReturnType<typeof vi.fn<(name: string | null) => void>>

  beforeEach(() => {
    onSelect = vi.fn<(name: string | null) => void>()
  })

  it('names the listbox and links its description', () => {
    render(
      <>
        <p id="grant-help">Adding an employee gives them access.</p>
        <EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="People to add" describedBy="grant-help" />
      </>
    )
    const listbox = screen.getByRole('listbox', { name: 'People to add' })
    expect(listbox.getAttribute('aria-describedby')).toBe('grant-help')
  })

  it('searches by name and by department', () => {
    render(<EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="Employees" />)
    fireEvent.click(screen.getByRole('button', { name: /search employees/i }))
    const search = screen.getByPlaceholderText(/filter/i)

    fireEvent.change(search, { target: { value: 'developer' } })
    expect(screen.getByText('Lead Developer')).toBeDefined()
    expect(screen.queryByText('Content Lead')).toBeNull()

    fireEvent.change(search, { target: { value: 'content' } })
    expect(screen.getByText('Content Lead')).toBeDefined()
    expect(screen.getByText('Content Writer')).toBeDefined()
    expect(screen.queryByText('Lead Developer')).toBeNull()
  })

  it('moves with the arrow keys and picks with Enter', () => {
    render(<EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="Employees" />)
    const listbox = screen.getByRole('listbox', { name: 'Employees' })
    const first = screen.getByRole('option', { name: /Lead Developer/ })
    const second = screen.getByRole('option', { name: /Content Lead/ })

    expect(listbox.getAttribute('aria-activedescendant')).toBe(first.id)
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    expect(listbox.getAttribute('aria-activedescendant')).toBe(second.id)
    fireEvent.keyDown(listbox, { key: 'ArrowUp' })
    expect(listbox.getAttribute('aria-activedescendant')).toBe(first.id)
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('lead-developer')
  })

  it('closes the search on Escape and lets the key go no further', () => {
    const parentKeyDown = vi.fn()
    render(
      <div onKeyDown={parentKeyDown}>
        <EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="Employees" />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: /search employees/i }))
    const search = screen.getByPlaceholderText(/filter/i)
    fireEvent.change(search, { target: { value: 'content' } })
    fireEvent.keyDown(search, { key: 'Escape' })

    expect(screen.queryByPlaceholderText(/filter/i)).toBeNull()
    expect(screen.getByRole('button', { name: /search employees/i })).toBeDefined()
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('with lead, starts on the lead row and returns to it with ArrowUp', () => {
    render(
      <EmployeePicker
        employees={employees}
        selected={null}
        onSelect={onSelect}
        label="Employees"
        lead={{ label: 'Hundredfold', content: <span>Hundredfold COO</span> }}
      />
    )
    const listbox = screen.getByRole('listbox', { name: 'Employees' })
    const lead = screen.getByRole('option', { name: 'Hundredfold' })
    expect(lead.getAttribute('aria-selected')).toBe('true')
    expect(listbox.getAttribute('aria-activedescendant')).toBe(lead.id)

    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    fireEvent.keyDown(listbox, { key: 'ArrowUp' })
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(null)
  })

  it('without lead, starts at the first employee and never lands on an empty row', () => {
    render(<EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="Employees" />)
    const listbox = screen.getByRole('listbox', { name: 'Employees' })
    const first = screen.getByRole('option', { name: /Lead Developer/ })
    expect(listbox.getAttribute('aria-activedescendant')).toBe(first.id)

    fireEvent.keyDown(listbox, { key: 'ArrowUp' })
    expect(listbox.getAttribute('aria-activedescendant')).toBe(first.id)
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('lead-developer')
    expect(onSelect).not.toHaveBeenCalledWith(null)
  })

  it('names Added rows, ignores a click on one, and skips it with the arrow keys', () => {
    render(
      <EmployeePicker
        employees={[
          { name: 'one', displayName: 'One', department: 'platform', rank: 'employee' },
          { name: 'two', displayName: 'Two', department: 'platform', rank: 'employee' },
          { name: 'three', displayName: 'Three', department: 'platform', rank: 'employee' },
        ]}
        added={['two']}
        selected={null}
        onSelect={onSelect}
        label="Employees"
      />
    )
    const listbox = screen.getByRole('listbox', { name: 'Employees' })
    const added = screen.getByRole('option', { name: /Two/ })
    expect(added.getAttribute('aria-disabled')).toBe('true')
    expect(added.textContent).toContain('Added')

    fireEvent.click(added)
    expect(onSelect).not.toHaveBeenCalled()

    // Starting on One, ArrowDown skips the added row for Three.
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    const three = screen.getByRole('option', { name: /Three/ })
    expect(listbox.getAttribute('aria-activedescendant')).toBe(three.id)
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('three')
  })

  it('does not pick an added row when it is the only one, by mouse or keyboard', () => {
    render(
      <EmployeePicker
        employees={[{ name: 'one', displayName: 'One', department: 'platform', rank: 'employee' }]}
        added={['one']}
        selected={null}
        onSelect={onSelect}
        label="Employees"
      />
    )
    const listbox = screen.getByRole('listbox', { name: 'Employees' })
    const added = screen.getByRole('option', { name: /One/ })
    expect(added.getAttribute('aria-disabled')).toBe('true')
    expect(listbox.getAttribute('aria-activedescendant')).toBeNull()

    fireEvent.click(added)
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('keeps option ids unique when two pickers share a page', () => {
    render(
      <>
        <EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="First" />
        <EmployeePicker employees={employees} selected={null} onSelect={onSelect} label="Second" />
      </>
    )
    const [first, second] = screen.getAllByRole('listbox')
    const firstId = first.getAttribute('aria-activedescendant')
    const secondId = second.getAttribute('aria-activedescendant')
    expect(firstId).toBeTruthy()
    expect(secondId).toBeTruthy()
    expect(firstId).not.toBe(secondId)
    expect(document.getElementById(firstId!)).toBeTruthy()
    expect(document.getElementById(secondId!)).toBeTruthy()
    const firstOptions = within(first).getAllByRole('option').map((option) => option.id)
    const secondOptions = within(second).getAllByRole('option').map((option) => option.id)
    expect(firstOptions.filter((id) => secondOptions.includes(id))).toEqual([])
  })
})
