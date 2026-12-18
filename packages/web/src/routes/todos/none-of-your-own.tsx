import { Link } from "react-router-dom"
import { noneOfYourOwn } from "./own-employees"

/* What a list of employees says when a personal board has none of its own to offer. For a member it leads to the screen where they add one;
 * an owner adds theirs on their personal board, so theirs is words alone. */

export function NoneOfYourOwn({ viewer }: { viewer: "operator" | "member" }) {
  if (viewer !== "member") return <>{noneOfYourOwn(viewer)}</>
  const [lead, ...rest] = noneOfYourOwn("member").split("Add one under Employees")
  return (
    <>
      {lead}
      <Link to="/employees" className="text-[var(--accent)] underline underline-offset-2" data-testid="none-of-your-own-link">Add one under Employees</Link>
      {rest.join("Add one under Employees")}
    </>
  )
}
