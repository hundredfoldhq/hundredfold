/**
 * What of an agents' note will look different in the rich note made of it, said in words from this list and no others:
 * nothing of the note is ever quoted back.
 */
export const DIFFERENCES = {
  html: "A block of HTML is kept as code.",
  tag: "A tag inside a sentence is kept as text.",
  footnote: "A footnote is kept as written.",
  maths: "Maths is kept as written.",
  frontMatter: "The settings at the top of the file are kept as code.",
  tableInside: "A quote or list item that holds a table is kept as code.",
  definition: "A link definition is kept as code.",
  link: "A link that the note cannot follow is kept as text.",
  other: "Something the note has no form for is kept as it was written.",
  pictureWithin: "A picture inside a sentence or a table, or one with a title, is kept as text.",
  picturePath: "A picture that is a file on a computer is kept as text.",
  pictureNotTaken: "A picture that cannot be taken in is kept as a link.",
  picturePrivate: "A picture that not everyone may open is kept as a link.",
  pictureInternet: "Pictures from the internet load when you click them.",
  canvas: "The canvas block becomes cards on the canvas.",
  canvasAsCode: "A canvas block that cannot be read is kept as code.",
} as const

export type Difference = keyof typeof DIFFERENCES

/** Their sentences, in the order of the list whatever order they were met in. */
export const sentences = (met: ReadonlySet<Difference>): string[] =>
  (Object.keys(DIFFERENCES) as Difference[]).filter((one) => met.has(one)).map((one) => DIFFERENCES[one])
