import { createContext, useContext } from 'react'

/** Runs a write that changes `apps:` in config.yaml. The Settings page holds that file open, so it wraps the write to
 *  keep its own copy in step; anywhere else the write simply runs. */
type AroundAppsWrite = <T>(write: () => Promise<T>) => Promise<T>

const AppsWriteContext = createContext<AroundAppsWrite>((write) => write())

export const AppsWriteProvider = AppsWriteContext.Provider
export const useAroundAppsWrite = (): AroundAppsWrite => useContext(AppsWriteContext)
