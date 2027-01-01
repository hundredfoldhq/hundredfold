import { noticeFileTexts } from "../notes/human/notice.js";
import type { GatewayEmit } from "@hundredfold/gateway-events";
import { appRuntime } from "../apps/runtime.js";
import { loadJobs } from "../cron/jobs.js";
import { reloadScheduler } from "../cron/scheduler.js";
import { logger } from "../shared/logger.js";
import { setDepartmentChangeListener } from "./department-registry.js";
import { syncDepartmentStages } from "./department-stage/stage.js";
import type { WatcherCallbacks } from "./watcher.js";

/** The two reloads that only the server can perform, since they own state it holds. */
export interface WatchDependencies {
  reloadConfig: () => void;
  reloadOrg: () => void;
  emit: GatewayEmit;
}

/** config.yaml is what turns an app off, so this is the edge a disabled app loses its worker on. */
function reconcileApps(): void {
  void appRuntime()?.reconcile().catch((err) => logger.error(`Apps reconcile failed: ${err instanceof Error ? err.message : err}`));
}

/** What the gateway does when a watched path changes. Each callback re-reads the
 *  thing that changed and tells connected clients, so an edit on disk takes effect
 *  without a restart. */
export function gatewayWatchCallbacks({ reloadConfig, reloadOrg, emit }: WatchDependencies): WatcherCallbacks {
  // A department file edited, refused or deleted changes its scope badge and panel, so
  // clients refetch the department list.
  setDepartmentChangeListener((slug) => {
    emit("company:changed", { entity: "department", action: "changed", id: slug });
    syncDepartmentStages(slug);
  });
  // Every scoped department's stage directory is brought up to date at boot, and again on the triggers below (FR-020a).
  syncDepartmentStages();
  return {
    onConfigReload: () => {
      reloadConfig();
      reconcileApps();
    },
    onCronReload: () => {
      const updatedJobs = loadJobs();
      noticeFileTexts({ jobs: updatedJobs });
      const { scheduled, skipped } = reloadScheduler(updatedJobs);
      logger.info(`Cron jobs reloaded (${scheduled} scheduled${skipped > 0 ? `, ${skipped} invalid skipped` : ""})`);
      emit("cron:reloaded", {});
    },
    onOrgChange: reloadOrg,
    onSkillsChange: () => {
      logger.info("Skills changed, notifying clients");
      emit("skills:changed", {});
      syncDepartmentStages();
    },
    onDepartmentInstructionsChange: () => syncDepartmentStages(),
  };
}
