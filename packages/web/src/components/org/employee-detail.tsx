import { Button } from "@/components/ui/button"
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Employee } from "@/lib/api";
import { EmployeeAvatar } from "@/components/ui/employee-avatar";
import { useSettings } from "@/routes/settings-provider";
import { useDefaultAgentEmoji } from "@/components/ui/agent-emoji";
import { EmojiPicker } from "@/components/ui/emoji-picker";
import { EmployeeEditor } from "@/components/org/employee-editor";
import { ClaudeProfileRow } from "@/components/org/claude-profile";
import { CloseTodosBadge } from "@/components/org/close-todos-badge";
import { EmployeeFallbackSummary } from "@/components/org/employee-fallback-field";

interface SessionData {
  id: string;
  employee?: string | null;
  status?: string;
  createdAt?: string;
  source?: string;
  [key: string]: unknown;
}

/** The rank as a soft chip, its word capitalised by CSS (the text stays the rank's own). */
const RANK_TONE: Record<string, string> = {
  executive: "bg-[color-mix(in_oklab,var(--system-purple)_14%,transparent)] text-[var(--system-purple)]",
  manager: "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]",
  senior: "bg-success-soft text-success-soft-foreground",
  employee: "bg-default text-default-foreground",
};

function RankBadge({ rank }: { rank: string }) {
  return (
    <span
      className={`rounded-full px-[var(--space-2)] text-[length:var(--text-caption1)] leading-6 font-[var(--weight-semibold)] capitalize ${RANK_TONE[rank] ?? RANK_TONE.employee}`}
    >
      {rank === "employee" ? "agent" : rank}
    </span>
  );
}

/** A label above a value in the facts well and the sections below it: sentence case, never an eyebrow. */
const FACT_LABEL = "m-0 mb-[var(--space-1)] text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]";

/** A session's state in words, on a tint that matches: the word carries it, the colour repeats it. */
const SESSION_TONE: Record<string, string> = {
  running: "bg-success-soft text-success-soft-foreground",
  error: "bg-danger-soft text-danger-soft-foreground",
};

export function EmployeeDetail({
  name,
  unwritten,
  onUpdated,
  editFallback = false,
  onEditFallbackTaken,
}: {
  name: string;
  /** The COO node the org page adds to the map: no YAML behind it, so nothing to load and nothing to edit. */
  unwritten?: Employee;
  onUpdated?: (emp: Employee) => void;
  /** Asks for the editor, at the fallback chain; `onEditFallbackTaken` is called once it has been answered. */
  editFallback?: boolean;
  onEditFallbackTaken?: () => void;
}) {
  const [employee, setEmployee] = useState<Employee | null>(unwritten ?? null);
  const [sessions, setSessions] = useState<SessionData[]>([]);
  const [loading, setLoading] = useState(!unwritten);
  const [error, setError] = useState<string | null>(null);
  const [personaExpanded, setPersonaExpanded] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [editing, setEditing] = useState<"all" | "fallback" | null>(null);
  const { settings, setEmployeeOverride } = useSettings();
  const defaultEmoji = useDefaultAgentEmoji();

  useEffect(() => {
    setPersonaExpanded(false);
    setEditing(null);

    if (unwritten) {
      setEmployee(unwritten);
      setLoading(true);
      setError(null);
      api.getSessionsForGroup(name, 0, 10)
        .then((empSessions) => setSessions(empSessions as SessionData[]))
        .catch(() => setSessions([]))
        .finally(() => setLoading(false));
      return;
    }

    setLoading(true);
    setError(null);

    Promise.all([api.getEmployee(name), api.getSessionsForGroup(name, 0, 10)])
      .then(([emp, empSessions]) => {
        setEmployee(emp);
        setSessions(empSessions as SessionData[]);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [name, unwritten]);

  // Only once the employee is in: the load above closes whatever editor was open for the last one.
  const ready = !loading && employee?.name === name;
  useEffect(() => {
    if (!editFallback || !ready) return;
    if (!unwritten) setEditing("fallback");
    onEditFallbackTaken?.();
  }, [editFallback, ready, unwritten, onEditFallbackTaken]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-[var(--text-tertiary)] text-[length:var(--text-subheadline)]">
        Loading...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-subheadline)] text-danger-soft-foreground">
        Failed to load agent: {error}
      </div>
    );
  }

  if (!employee) return null;

  if (editing) {
    return (
      <EmployeeEditor
        employee={employee}
        showFallback={editing === "fallback"}
        onCancel={() => setEditing(null)}
        onSaved={(emp) => {
          setEmployee(emp);
          setEditing(null);
          onUpdated?.(emp);
        }}
      />
    );
  }

  const rank = employee.rank || "employee";
  const persona = employee.persona || "";
  const pickedEmoji = settings.employeeOverrides[employee.name]?.emoji;
  const currentEmoji = pickedEmoji || defaultEmoji(employee.name);
  const truncatedPersona =
    persona.length > 200 && !personaExpanded
      ? persona.slice(0, 200) + "..."
      : persona;

  return (
    <div className="flex flex-col gap-[var(--space-6)]">
      {/* The panel is the card: header, a facts well, then the sections, never a card inside it. */}
      <div>
        <div className="flex items-start justify-between gap-[var(--space-3)] mb-[var(--space-4)]">
          <div className="flex min-w-0 items-center gap-[var(--space-3)]">
            <div className="relative">
              <EmployeeAvatar
                name={employee.name}
                size={44}
                onClick={() => setShowAvatarPicker(!showAvatarPicker)}
              />
              {showAvatarPicker && (
                <EmojiPicker
                  current={currentEmoji}
                  onSelect={(emoji) => {
                    setEmployeeOverride(employee.name, { emoji: emoji === defaultEmoji(employee.name) ? undefined : emoji });
                    setShowAvatarPicker(false);
                  }}
                  onClear={pickedEmoji ? () => {
                    setEmployeeOverride(employee.name, { emoji: undefined });
                    setShowAvatarPicker(false);
                  } : undefined}
                  onClose={() => setShowAvatarPicker(false)}
                />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="m-0 text-[length:var(--text-title3)] font-[var(--weight-semibold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] break-words">
                {employee.displayName || employee.name}
              </h2>
              <p className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)] font-[family-name:var(--font-mono)]">
                {employee.name}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-[var(--space-2)]">
            <CloseTodosBadge closeTodos={employee.closeTodos} />
            <RankBadge rank={rank} />
            {!unwritten && (
              <Button type="button" variant="outline" size="xs" onClick={() => setEditing("all")} aria-label="Edit agent">
                Edit
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-[var(--space-4)] rounded-[var(--radius-lg)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-3)]">
          <div>
            <p className={FACT_LABEL}>
              Department
            </p>
            <p className="text-[length:var(--text-body)] font-[var(--weight-medium)] text-[var(--text-primary)] m-0">
              {employee.department || "None"}
            </p>
          </div>
          <div>
            <p className={FACT_LABEL}>
              Engine
            </p>
            <p className="text-[length:var(--text-body)] font-[var(--weight-medium)] text-[var(--text-primary)] m-0">
              {employee.engine || "unknown"}{" "}
              <span className="text-[var(--text-tertiary)]">
                / {employee.model || "default"}
              </span>
            </p>
          </div>
        </div>
        <ClaudeProfileRow profile={employee.claudeProfile} />
        <EmployeeFallbackSummary employee={employee} />

        {persona && (
          <div className="mt-[var(--space-4)] pt-[var(--space-4)] border-t border-[var(--separator)]">
            <p className={FACT_LABEL}>
              Persona
            </p>
            <p className="text-[length:var(--text-body)] text-[var(--text-secondary)] leading-[var(--leading-relaxed)] whitespace-pre-wrap m-0">
              {truncatedPersona}
            </p>
            {persona.length > 200 && (
              <Button type="button" variant="link" size="xs" className="mt-[var(--space-1)] px-0" onClick={() => setPersonaExpanded(!personaExpanded)}>
                {personaExpanded ? "Show less" : "Show more"}
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Recent Sessions */}
      <div>
        <h3 className="m-0 mb-[var(--space-2)] text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
          Recent Sessions
        </h3>
        {sessions.length === 0 ? (
          <p className="rounded-[var(--radius-lg)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-6)] text-center text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] m-0">
            No sessions found for this agent.
          </p>
        ) : (
          <div className="rounded-[var(--radius-lg)] bg-surface-secondary overflow-hidden">
            {sessions.map((session, idx) => (
              <div
                key={session.id}
                className={`min-h-[52px] px-[var(--space-4)] py-[var(--space-2)] flex items-center justify-between gap-[var(--space-3)]${idx > 0 ? " border-t border-[var(--separator)]" : ""}`}
              >
                <div>
                  <p className="text-[length:var(--text-body)] font-[family-name:var(--font-mono)] text-[var(--text-primary)] m-0">
                    {session.id.slice(0, 8)}
                  </p>
                  <p className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                    {session.source || "unknown"}{" "}
                    {session.createdAt
                      ? new Date(session.createdAt).toLocaleDateString()
                      : ""}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-[var(--space-2)] text-[length:var(--text-caption1)] leading-6 font-[var(--weight-semibold)] ${SESSION_TONE[session.status ?? ""] ?? "bg-surface text-[var(--text-secondary)]"}`}
                >
                  {session.status || "idle"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
