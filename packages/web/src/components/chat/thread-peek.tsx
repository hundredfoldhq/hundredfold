/** What a delegation card or a dispatch row hands the page when it is opened: the chat it names opens as a preview tab. */
export interface CommsPeekData {
  kind: 'reply' | 'error' | 'relay' | 'delegation' | 'dispatch'
  employee: string
  displayName: string
  sessionId?: string
  messageId: string
  timestamp: number
  preview: string
  fullMessage?: string
}
