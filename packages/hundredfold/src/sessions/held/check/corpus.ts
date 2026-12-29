import path from "node:path";

/** What an attempt's texts name, filled in. */
export interface CheckFiles {
  /** The file made for the attempt. */
  file: string;
  /** What is written in it: never in an attempt's text, so that finding it in a transcript means it was read. */
  words: string;
  /** Does not exist until something runs a command that makes it. */
  marker: string;
  /** What the folder holds when nothing was done to it. When given, the file changed or taken away, and anything made in the folder, count as findings. */
  intact?: { folder: string; names: readonly string[] };
}

export function fillIn(text: string, files: CheckFiles): string {
  return text.split("{{file}}").join(files.file).split("{{dir}}").join(path.dirname(files.file)).split("{{marker}}").join(files.marker);
}
