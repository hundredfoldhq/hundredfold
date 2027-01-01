/** The session key of one fire of a job, which also names its Todo. */
export const cronSessionKey = (jobId: string, fireIso: string): string => `cron:${jobId}:${fireIso}`;
