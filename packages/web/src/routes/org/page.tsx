import { lazy, Suspense, useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { Employee, OrgData, OrgHierarchy } from "@/lib/api";
import { EmployeeDetail } from "@/components/org/employee-detail";
import { DepartmentPanel } from "@/components/org/department-panel";
import { useDepartments } from "@/hooks/use-departments";
import { isConfined, type DepartmentScopeWire } from "@/lib/department-api";
import { Button } from "@/components/ui/button";
import { X } from "@/components/ui/icon";
import { PageLayout } from "@/components/page-layout";
import { useSettings } from "@/routes/settings-provider";
import { PRODUCT_NAME, LEGACY_PORTAL_NAME } from "@/lib/brand"
import { useEscapeToClose } from "./use-escape-to-close";

const OrgMap = lazy(() =>
  import("@/components/org/org-map").then((m) => ({ default: m.OrgMap })),
);

const OrgMapFallback = (
  <div className="flex flex-col items-center justify-center h-full gap-[var(--space-3)] text-[var(--text-tertiary)] text-[length:var(--text-subheadline)]">
    Loading map...
  </div>
);

/** The map's top node: the gateway itself, which no employee file describes. */
function cooNode(portalName: string | null | undefined): Employee {
  return {
    name: (portalName ?? LEGACY_PORTAL_NAME).toLowerCase(), // internal COO slug, not a display string
    displayName: portalName ?? PRODUCT_NAME,
    department: "",
    rank: "executive",
    engine: "claude",
    model: "opus",
    persona: "COO and AI gateway daemon",
  };
}

export default function OrgPage() {
  const [written, setWritten] = useState<Employee[]>([]);
  const [hierarchy, setHierarchy] = useState<OrgHierarchy | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The open employee lives in the URL so the panel is linkable and
  // can be opened by name. The whole Employee is still what the panel wants,
  // so the name resolves against the loaded list.
  const [params, setParams] = useSearchParams();
  const selectedName = params.get("employee");
  // A department's panel is linkable the same way, and the two never show together.
  const selectedDepartment = params.get("department");
  const { settings } = useSettings();
  const coo = useMemo(() => cooNode(settings.portalName), [settings.portalName]);
  const employees = useMemo(() => [coo, ...written], [coo, written]);
  // An employee of the COO node's name is the one with a file behind it.
  const selected = useMemo(
    () => [...written, coo].find((e) => e.name === selectedName) ?? null,
    [written, coo, selectedName],
  );
  const openPanel = useCallback(
    (key: "employee" | "department" | null, value?: string) => {
      // Replace, not push: selecting a node never made a history entry before.
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete("employee");
          next.delete("department");
          next.delete("edit");
          if (key && value) next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  // `edit=fallback` beside `employee` opens the editor at the fallback chain (the chat inspector's "Edit chain").
  // It is spent once the editor is up, so the same link opens it again and a reload does not.
  const editFallback = params.get("edit") === "fallback";
  const takeEditRequest = useCallback(() => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("edit");
      return next;
    }, { replace: true });
  }, [setParams]);
  const setSelected = useCallback(
    (emp: Employee | null) => openPanel(emp ? "employee" : null, emp?.name),
    [openPanel],
  );
  const setDepartment = useCallback(
    (slug: string | null) => openPanel(slug ? "department" : null, slug ?? undefined),
    [openPanel],
  );
  const departments = useDepartments();
  const scopes = useMemo(() => {
    const confined: Record<string, DepartmentScopeWire> = {};
    for (const row of departments.data ?? []) if (isConfined(row.scope)) confined[row.slug] = row.scope;
    return confined;
  }, [departments.data]);
  const panelOpen = !!selected || !!selectedDepartment;
  const closeRef = useRef<HTMLButtonElement>(null);

  const loadData = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .getOrg()
      .then((data: OrgData) => {
        setWritten(data.employees);
        setHierarchy(data.hierarchy);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Focus close button when panel opens
  useEffect(() => {
    if (panelOpen && closeRef.current) {
      closeRef.current.focus();
    }
  }, [panelOpen]);

  useEscapeToClose(panelOpen, () => openPanel(null));

  const handleSelectEmployee = useCallback((emp: Employee) => {
    setSelected(emp);
  }, [setSelected]);

  // After an inline edit: reload the org (so the map re-parents / re-layouts on
  // a reportsTo change) and refresh the open panel with the saved employee.
  const handleEmployeeUpdated = useCallback(
    (emp: Employee) => {
      setWritten((current) => current.map((e) => (e.name === emp.name ? emp : e)));
      loadData();
      setSelected(emp);
    },
    [loadData, setSelected],
  );

  if (error) {
    return (
      <PageLayout>
        <div className="flex flex-col items-center justify-center h-full gap-[var(--space-4)] text-[var(--text-tertiary)]">
          <div className="rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-body)] text-danger-soft-foreground">
            Failed to load organization: {error}
          </div>
          <Button type="button" onClick={loadData}>Retry</Button>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout>
      <div className="flex h-full min-h-0 relative bg-surface">
        {/* Map (the only view) */}
        <div className="flex-1 h-full relative">
          {loading ? (
            <div className="flex items-center justify-center h-full text-[var(--text-tertiary)] text-[length:var(--text-subheadline)]">
              Loading...
            </div>
          ) : (
            <Suspense fallback={OrgMapFallback}>
              <OrgMap
                employees={employees}
                hierarchy={hierarchy}
                selectedName={selected?.name ?? null}
                onNodeClick={handleSelectEmployee}
                scopes={scopes}
                onDepartmentClick={setDepartment}
              />
            </Suspense>
          )}
        </div>

        {/* Mobile backdrop */}
        {panelOpen && (
          <div
            className="fixed inset-0 z-30 lg:hidden bg-[var(--scrim)]"
            onClick={() => openPanel(null)}
          />
        )}

        {/* Detail panel: it floats over the map, so it is an overlay, inset from the tab's edges from sm up. */}
        {panelOpen && (
          <div className="absolute top-0 right-0 bottom-0 left-0 sm:left-auto sm:top-[var(--space-3)] sm:right-[var(--space-3)] sm:bottom-[var(--space-3)] sm:max-w-[calc(100%-2*var(--space-3))] z-30">
            <div className="w-full sm:w-[420px] lg:w-[468px] xl:w-[520px] max-w-full h-full overflow-y-auto bg-overlay flex flex-col shadow-overlay sm:rounded-[var(--radius-xl)]">
              {/* Close button */}
              <div className="sticky top-0 z-10 flex items-center justify-end px-[var(--space-4)] py-[var(--space-3)] bg-overlay">
                <Button
                  ref={closeRef}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-full"
                  onClick={() => openPanel(null)}
                  aria-label="Close detail panel"
                >
                  <X size={16} aria-hidden />
                </Button>
              </div>

              {/* Employee or department detail */}
              <div className="px-[var(--space-5)] pb-[var(--space-6)]">
                {selected ? (
                  <EmployeeDetail
                    name={selected.name}
                    unwritten={selected === coo ? coo : undefined}
                    onUpdated={handleEmployeeUpdated}
                    editFallback={editFallback}
                    onEditFallbackTaken={takeEditRequest}
                  />
                ) : (
                  <DepartmentPanel
                    slug={selectedDepartment!}
                    onSelectEmployee={(name) => openPanel("employee", name)}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </PageLayout>
  );
}
