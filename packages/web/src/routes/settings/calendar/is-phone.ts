/** Whether Settings is on a phone, at the width its rows fold at: what it opens is then a sheet. */
export const isPhone = (): boolean => window.matchMedia("(max-width: 767px)").matches
