/** The last moment next week's box can be skipped: Tuesday, before the packing list is printed. */
export const CUT_OFF = { day: 2, hour: 18 }

export function canSkip(now) {
  const day = now.getUTCDay() || 7
  return day < CUT_OFF.day || (day === CUT_OFF.day && now.getUTCHours() < CUT_OFF.hour)
}

const WEEK = 7 * 24 * 60 * 60 * 1000

/** Skipping moves the next box on by a week; undoing it puts the box back. */
export const skip = (member) => ({ ...member, nextBox: new Date(+member.nextBox + WEEK), skipped: true })
export const undo = (member) => ({ ...member, nextBox: new Date(+member.nextBox - WEEK), skipped: false })

/** A skipped week is never charged. */
export const charge = (member, price) => (member.skipped ? 0 : price)
