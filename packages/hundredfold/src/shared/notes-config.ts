/** Notes are on unless `gateway.notesEnabled` is `false`. */
export const notesOn = (config: { gateway?: { notesEnabled?: boolean } }): boolean => config.gateway?.notesEnabled !== false;
