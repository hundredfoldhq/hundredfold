/** The types of the one part of css-tree used here: its selector parser, without the rest of it. */
declare module 'css-tree/selector-parser' {
  const parseSelector: typeof import('css-tree').parse
  export default parseSelector
}
