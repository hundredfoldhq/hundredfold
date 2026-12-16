import * as React from "react"
import { Autocomplete } from "react-aria-components/Autocomplete"
import { Input } from "react-aria-components/Input"
import { SearchField } from "react-aria-components/SearchField"

import { cn } from "@/lib/utils"

/** A search field above the list that moves through the items with the arrow keys and filters nothing
 *  itself (the caller owns the list). Focus stays in the field; the item it is on is `data-focused`. */
export type MenuSearch = {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
  className?: string
  inputClassName?: string
  /** A key pressed in the field, before React Aria's own. */
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void
}

const noFilter = () => true

/** The search field and the list under it, in a menu's surface or a submenu's. */
export function SearchBody({ search, list }: { search: MenuSearch; list: React.ReactNode }) {
  return (
    <Autocomplete inputValue={search.value} onInputChange={search.onChange} filter={noFilter}>
      <SearchField aria-label={search.label} className={cn("px-1 pb-1", search.className)}>
        <Input type="search" placeholder={search.placeholder} className={search.inputClassName} onKeyDown={search.onKeyDown} />
      </SearchField>
      {list}
    </Autocomplete>
  )
}
