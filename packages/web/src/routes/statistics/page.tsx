import { Link } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { UsageSection } from "./usage-section"

/** What agents used: tokens, cost, sessions and messages, charted per day, engine, login and model. */
export default function StatisticsPage() {
  return (
    <PageLayout>
      <PageScaffold
        contentWidth="1080px"
        header={
          <LargeTitleHeader
            title="Statistics"
            subtitle={
              <>
                What agents used, not what is left of an allowance. For that, see{" "}
                <Link to="/limits" className="text-[var(--accent-soft-foreground)] underline underline-offset-2">
                  Engines
                </Link>
                .
              </>
            }
          />
        }
      >
        <UsageSection />
      </PageScaffold>
    </PageLayout>
  )
}
