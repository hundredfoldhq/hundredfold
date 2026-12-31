// Shared org-map node geometry. The employee node component renders at exactly
// NODE_W x NODE_H; both the d3-tree layout and the dagre fallback use these so
// node-size never drifts from what dagre/d3 think a node is.
export const NODE_W = 220
export const NODE_H = 88

/** The group of agents whose department is not told: it is no department, so it opens no department panel. */
export const NO_DEPARTMENT = "No department"

// React Flow draws its edge layer below the node layer, so an opaque department
// well at the default z-index covers every reporting line inside it. Put the well
// behind the edge layer; employee cards keep the default and stay above both.
export const DEPARTMENT_Z = -1
