/**
 * The UI and host half of `@hundredfold/app`: the dashboard's own React, its UI primitives and the host verbs.
 * `./app.ts` adds what depends on the app asking.
 *
 * Everything here is the dashboard's own instance, never a copy. The types an app is checked against are the
 * hand-written `app-sdk/*.d.ts` in the gateway package.
 */
import React from 'react'

export { React }
export { Fragment, jsx, jsxs } from 'react/jsx-runtime'

export { queryClient } from '@/lib/query-client'
export { cn } from '@/lib/utils'

export { Badge } from '@/components/ui/badge'
export { Button } from '@/components/ui/button'
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
// Name-keyed rather than a component an app imports: the loader's allowlist is
// the app SDK, React and the JSX runtime, so an icon library is out of reach.
export { Icon } from '@/components/ui/icon'
export type { IconName } from '@/components/ui/icon'
export { Input } from '@/components/ui/input'
export { ScrollArea } from '@/components/ui/scroll-area'
export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
export { Skeleton } from '@/components/ui/skeleton'
export { Switch } from '@/components/ui/switch'
export { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
export { Textarea } from '@/components/ui/textarea'
export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

export { host, PluginSdkError } from './host'
export type { PluginHost } from './host'
export { PluginHostDeniedError } from './host-permissions'
export type { PluginHostVerb } from './host-permissions'
export type {
  HostConnectorMessage,
  HostCronJob,
  HostCronRun,
  HostEmployee,
  HostKnowledgeResult,
  HostNote,
  HostNoteContent,
  HostNoteDraft,
  HostSession,
  HostSessionSpawn,
  HostTodo,
  HostTodoComment,
  HostTodoDraft,
  HostTodoFilter,
  HostTodoStatus,
  PluginHostConnectors,
  PluginHostCron,
  PluginHostEmployees,
  PluginHostKnowledge,
  PluginHostNotes,
  PluginHostSessions,
  PluginHostTodos,
} from './host-verbs'
export type { HostEvent, HostEventHandler } from './host-events'
export type { GatewayStatus, HostState } from './host-state'
export type { HostNotice, HostNotifyLevel } from './host-bridge'
