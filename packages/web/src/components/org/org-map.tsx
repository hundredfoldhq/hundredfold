import "@xyflow/react/dist/style.css"
import {
  ReactFlow,
  Controls,
  useNodesState,
  useEdgesState,
  type Node,
  ConnectionLineType,
} from "@xyflow/react"
import { useCallback, useEffect } from "react"
import type { Employee, OrgHierarchy } from "@/lib/api"
import type { DepartmentScopeWire } from "@/lib/department-api"
import { nodeTypes } from "@/components/org/employee-node"
import { edgeTypes } from "@/components/org/org-route-edge"
import { NO_DEPARTMENT } from "@/components/org/layout/constants"
import { computeOrgLayout } from "@/components/org/layout/use-layouted-elements"
import { useTheme } from "@/routes/providers"

interface OrgMapProps {
  employees: Employee[]
  hierarchy?: OrgHierarchy
  selectedName: string | null
  onNodeClick: (employee: Employee) => void
  /** The scope of each department that is not open, by slug. */
  scopes?: Record<string, DepartmentScopeWire>
  /** A department's group box was clicked. */
  onDepartmentClick?: (slug: string) => void
}

/** The flow's nodes and edges, rebuilt whenever the roster, the hierarchy, the
 *  selection or a department's scope changes. */
function useOrgLayout(
  employees: Employee[],
  hierarchy: OrgHierarchy | undefined,
  selectedName: string | null,
  scopes: Record<string, DepartmentScopeWire> | undefined,
) {
  const buildLayout = useCallback(
    () => computeOrgLayout(employees, hierarchy, selectedName, scopes),
    [employees, hierarchy, selectedName, scopes],
  )

  const { nodes: initialNodes, edges: initialEdges } = buildLayout()
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges)

  useEffect(() => {
    const { nodes: n, edges: e } = buildLayout()
    setNodes(n)
    setEdges(e)
  }, [buildLayout, setNodes, setEdges])

  return { nodes, edges, onNodesChange, onEdgesChange }
}

export function OrgMap({ employees, hierarchy, selectedName, onNodeClick, scopes, onDepartmentClick }: OrgMapProps) {
  const { nodes, edges, onNodesChange, onEdgesChange } = useOrgLayout(employees, hierarchy, selectedName, scopes)

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.type === "departmentGroup") {
        const { label } = node.data as { label: string }
        return label === NO_DEPARTMENT ? undefined : onDepartmentClick?.(label)
      }
      const employee = employees.find((e) => e.name === node.id)
      if (employee) onNodeClick(employee)
    },
    [employees, onNodeClick, onDepartmentClick],
  )

  // React Flow marks its root with a colour-mode class, and HeroUI's palette keys on the same `.light` and
  // `.dark` classes: left at its default ("light") it turns every Hero surface inside the map light in the
  // dark theme. It follows the app's own theme instead ("system" resolves the same way in both).
  const { theme } = useTheme()

  return (
    <ReactFlow
      colorMode={theme}
      nodes={nodes}
      edges={edges}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onNodeClick={handleNodeClick}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      connectionLineType={ConnectionLineType.SmoothStep}
      fitView
      fitViewOptions={{ padding: 0.22, duration: 400 }}
      minZoom={0.2}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
    >
      {/* Low-noise chrome: fit + zoom only, no lock/interactive toggle. It floats over the map, so it is
          an overlay; React Flow's own stylesheet is unlayered, hence the important utilities. */}
      <Controls
        position="bottom-left"
        className="overflow-hidden rounded-[var(--radius-md)]! border-0! bg-overlay! shadow-overlay!"
        showInteractive={false}
        style={{ left: 16, bottom: 16 }}
      />
    </ReactFlow>
  )
}
